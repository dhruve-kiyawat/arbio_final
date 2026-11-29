import "dotenv/config";
import express, { type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";

import { world, resetWorld, resById, resolveUnit, guestName, convByRes, caseById, taskById, tasksOf, hhmm, log, isInHouse, arrivalMs, SNAPSHOT, at, iso, unitById, reservationsOfUnit } from "./store.js";
import { onChange, changed, caseView, setTask, setStatus, escalate, timeline, addTaskTo, recomputeBaton, setTaskHook, openCasesFor, scopeFor, openCase } from "./engine.js";
import { PB, PLAYBOOKS, genericTaskReaction } from "./playbook/playbooks.js";
import { TEAMS, GLOBAL_RULES, COMPENSATION } from "./playbook/ontology.js";
import { ingestInbox, runRadar, radarItems, resetRadar } from "./radar.js";
import { handleGuestMessage, releaseAfterVerification, pushMessage, aiResolved } from "./agent.js";
import { advanceTo, replayStatus, allEvents, catchUpInbox } from "./replay.js";
import { copilotFor, caseBrief, draftReply, liveAssist } from "./copilot.js";
import { initLLM, llmStatus, llmText } from "./llm.js";
import { startVerification, checkVerification, vonageEnabled } from "./integrations/vonage.js";
import { tavilySearch, tavilyEnabled, tavilyMode } from "./integrations/tavily.js";
import { clickhouseEnabled, clickhouseStatus, initClickHouse, newRun, chInsights } from "./integrations/clickhouse.js";
import { gradiumToken, gradiumTTS, gradiumEnabled, VOICES } from "./integrations/gradium.js";
import type { Case } from "./types.js";
import { getPhoto, resetPhotos, ALLOWED_MIME } from "./vision.js";
import { insights, shiftHandover, confirmOwnership } from "./insights.js";

const PROD = process.env.NODE_ENV === "production";
// in dev the API sits behind Vite's proxy on 8787; in production one process serves both on PORT
const PORT = Number(process.env.API_PORT || (PROD && process.env.PORT) || 8787);

// ---------------------------------------------------------------- boot the world
setTaskHook((c, t) => {
  const pb = PB[c.type];
  try { pb?.onTask?.(c, t); } catch (e) { console.error(e); }
  try { genericTaskReaction(c, t); } catch (e) { console.error(e); }
});

function boot() {
  resetWorld();
  resetRadar();
  resetPhotos();
  newRun(); // a fresh ClickHouse run id per reset, so replays never mix
  aiResolved.length = 0;
  ingestInbox();
  runRadar();
  log({ kind: "system", text: `Snapshot loaded: Sat 28.11.2026 10:00. ${world.cases.length} cases opened from the inbox and the radar.`, actor: "Baton" });
}
boot();

// ---------------------------------------------------------------- app + security
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        "font-src": ["'self'", "https://fonts.gstatic.com"],
        "img-src": ["'self'", "data:", "blob:"],
        "media-src": ["'self'", "blob:", "data:"],
        "connect-src": ["'self'", "wss://api.gradium.ai", "https://api.gradium.ai"],
        // only our own Live view may embed a page (side-by-side guest and team); no other site can
        "frame-ancestors": ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }),
);
// small JSON everywhere; only the guest message route may carry one photo (resized in the browser)
const smallJson = express.json({ limit: "64kb" });
const photoJson = express.json({ limit: "4mb" });
app.use((req, res, next) => (/^\/api\/guest\/[^/]+\/message$/.test(req.path) ? photoJson : smallJson)(req, res, next));
app.use("/api", rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: "draft-7", legacyHeaders: false }));const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
const guestLimiter = rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: "draft-7", legacyHeaders: false });

const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isRes = (id: string) => /^rsv-[a-z0-9-]{6,40}$/.test(id);
const wrap = (fn: (req: Request, res: Response) => Promise<any> | any) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    console.error(e);
    res.status(500).json({ error: String(e?.message || "Server error").slice(0, 300) });
  });

// ---------------------------------------------------------------- staff auth with 2FA (Vonage)
type Session = { email: string; name: string; at: number };
// Signed, stateless session cookie (HMAC-SHA256), so a server restart does not log everyone out.
const SECRET = process.env.SESSION_SECRET || crypto.createHash("sha256").update(`baton-dev-${process.cwd()}`).digest("hex");
if (!process.env.SESSION_SECRET && PROD) console.warn("[auth] SESSION_SECRET not set: using a derived dev secret");
const revoked = new Set<string>();
const sign = (payload: string) => crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
function issueSession(s: Session) {
  const payload = Buffer.from(JSON.stringify({ ...s, n: crypto.randomBytes(8).toString("hex") })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function readSession(token?: string): Session | undefined {
  if (!token || revoked.has(token)) return;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return;
  const expect = sign(payload);
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return;
  try { return JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { return; }
}
const sessions = { get: (t: string) => readSession(t), delete: (t: string) => revoked.add(t) };
const pendingLogins = new Map<string, { email: string; name: string; at: number }>();
const cookie = (req: Request, name: string) => (req.headers.cookie || "").split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1];
const setCookie = (res: Response, name: string, value: string, maxAge: number) =>
  res.append("Set-Cookie", `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${PROD ? "; Secure" : ""}`);

function staffOf(req: Request) {
  const sid = cookie(req, "baton_session");
  const s = sid ? sessions.get(sid) : undefined;
  if (s && Date.now() - s.at > 12 * 3600_000) { sessions.delete(sid!); return undefined; }
  return s;
}
function requireStaff(req: Request, res: Response, next: NextFunction) {
  if (!staffOf(req)) return res.status(401).json({ error: "Login required" });
  next();
}

app.post("/api/auth/login", authLimiter, wrap(async (req, res) => {
  const email = str(req.body?.email, 120).toLowerCase();
  const password = str(req.body?.password, 120);
  const person = world.people.find((p: any) => p.type === "Employee" && p.contacts?.some((c: any) => c.type === "email" && c.value.toLowerCase() === email));
  const expected = process.env.STAFF_PASSWORD || "arbio-demo";
  const ok = person && password.length === expected.length && crypto.timingSafeEqual(Buffer.from(password), Buffer.from(expected));
  if (!ok) return res.status(401).json({ error: "Wrong email or password" });
  const loginId = crypto.randomBytes(24).toString("hex");
  pendingLogins.set(loginId, { email, name: person.name, at: Date.now() });
  const v = await startVerification(`staff:${loginId}`, "staff", "login");
  setCookie(res, "baton_login", loginId, 600);
  res.json({ step: "otp", to: v.to, demoCode: v.demoCode, channel: v.demoCode ? "demo" : "vonage-sms", name: person.name });
}));

app.post("/api/auth/verify", authLimiter, wrap(async (req, res) => {
  const loginId = cookie(req, "baton_login");
  const p = loginId ? pendingLogins.get(loginId) : undefined;
  if (!p || Date.now() - p.at > 10 * 60_000) return res.status(401).json({ error: "Login expired, start again" });
  const r = await checkVerification(`staff:${loginId}`, str(req.body?.code, 12));
  if (!r.ok) return res.status(401).json({ error: r.error || "Access denied" });
  pendingLogins.delete(loginId!);
  const sid = issueSession({ email: p.email, name: p.name, at: Date.now() });
  setCookie(res, "baton_session", sid, 12 * 3600);
  setCookie(res, "baton_login", "", 0);
  res.json({ ok: true, name: p.name });
}));

app.get("/api/auth/me", (req, res) => {
  const s = staffOf(req);
  res.json(s ? { loggedIn: true, name: s.name, email: s.email } : { loggedIn: false });
});
app.post("/api/auth/logout", (req, res) => {
  const sid = cookie(req, "baton_session");
  if (sid) sessions.delete(sid);
  setCookie(res, "baton_session", "", 0);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- live updates (SSE)
const streams = new Set<Response>();
let version = 0;
onChange(() => {
  version++;
  for (const s of streams) s.write(`data: ${JSON.stringify({ v: version, now: world.now })}\n\n`);
});
function sse(req: Request, res: Response) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.write(`data: ${JSON.stringify({ v: version, now: world.now })}\n\n`);
  streams.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => { clearInterval(ping); streams.delete(res); });
}

// ---------------------------------------------------------------- public / meta
app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/integrations", (_req, res) =>
  res.json({
    gemini: { enabled: llmStatus().enabled, model: llmStatus().model, fastModel: llmStatus().fastModel, decisionModel: llmStatus().decisionModel, error: llmStatus().error, calls: llmStatus().calls, decisions: llmStatus().decisions, lastMs: llmStatus().lastMs, lastDecisionMs: llmStatus().lastDecisionMs },
    vonage: { enabled: vonageEnabled(), staffPhone: !!process.env.STAFF_2FA_PHONE, guestPhone: !!process.env.GUEST_2FA_PHONE },
    gradium: { enabled: gradiumEnabled() },
    tavily: { enabled: tavilyEnabled(), mode: tavilyMode() },
    clickhouse: { enabled: clickhouseEnabled(), ...clickhouseStatus() },
  }));

/** Demo guest links (mock data only). */
app.get("/api/demo-guests", (_req, res) => {
  const list = world.reservations
    .filter((r: any) => r.channelName !== "hold" && (isInHouse(r) || (arrivalMs(r) > world.now - 86_400_000 && arrivalMs(r) - world.now < 8 * 86_400_000) || r.resourceId === "rsv-4008fed7aa7f"))
    .map((r: any) => ({ id: r.resourceId, name: guestName(r), unit: r.listingName, arrival: r.arrivalDate, departure: r.departureDate, lang: r.guest?.preferredLanguage, inHouse: isInHouse(r), past: at(r.departureDate, r.checkOutTime || "11:00") < world.now, openCases: openCasesFor(r.resourceId).length }))
    .sort((a: any, b: any) => Number(b.openCases > 0) - Number(a.openCases > 0) || a.arrival.localeCompare(b.arrival));
  res.json(list);
});

// ---------------------------------------------------------------- guest API (layer 1)
/** What a guest calls their own problem. Internal playbook names stay internal. */
const GUEST_TITLE: Record<string, string> = {
  heating_unit: "Heating and hot water", building_outage: "Heating and hot water", access: "Getting into your flat",
  mould: "Damp and mould", not_clean: "Cleaning", broken_item: "Something that is broken", parking: "Parking",
  turnover: "Check-in and check-out time", smoke_detector: "Smoke detector", extension: "Extending your stay",
  wifi: "Internet", noise: "House rules", pests: "Your stay and refund", compensation: "Your feedback",
  pets: "Bringing a pet", item_request: "Items for your stay", unclear: "Your message", info: "Your question",
};

function guestView(resId: string) {
  const r = resById(resId)!;
  const ru = resolveUnit(r.unitResourceId)!;
  const conv = convByRes(resId);
  const code = world.locks.accessCodes.find((a: any) => a.reservationResourceId === resId && a.status !== "expired")?.code;
  // only guest-facing playbooks show a tracker; radar's internal cases stay internal
  const cases = openCasesFor(resId).concat(world.cases.filter((c) => c.status === "closed" && c.primaryReservationId === resId)).filter((c) => c.guest && c.primaryReservationId === resId && PB[c.type]?.open);
  const v = world.verifications[resId];
  return {
    id: resId,
    guest: { firstName: r.guest.firstName, fullName: guestName(r), language: r.guest.preferredLanguage, guests: r.guest.composition?.numberOfGuests },
    stay: { arrival: r.arrivalDate, departure: r.departureDate, checkIn: r.checkInTime, checkOut: r.checkOutTime, channel: r.channelName, state: r.lifecycleState, nights: Math.round((at(r.departureDate) - at(r.arrivalDate)) / 86_400_000) },
    unit: { name: ru.name, headline: ru.unit.profile.headline, address: ru.address, location: ru.location, city: ru.cityName, property: ru.propertyName, wifi: isInHouse(r) ? ru.wifi : null, geo: ru.property?.profile?.address?.geoLocation, area: ru.unit.profile.area, beds: ru.unit.profile.beds?.length, rating: ru.unit.avgRating },
    access: {
      personalCode: isInHouse(r) || arrivalMs(r) - world.now < 2 * 86_400_000 ? code : null,
      steps: ru.checkInSteps.filter((s: any) => s.lock?.classification !== "backup").map((s: any) => ({ name: s.name, text: s.accessMethods?.[0]?.instructions || s.description })),
    },
    houseRules: ru.houseRules?.checkOutInstructions || [],
    messages: (conv?.messages || []).map((m: any) => ({ id: m.id, body: m.body, incoming: m.isIncoming, by: m.isIncoming ? "you" : m.sentBy || "Arbio", at: m.date, ai: m.sentBy === "Baton AI", photos: (m.attachments || []).filter((a: any) => typeof a === "string" && a.startsWith("photo:")).map((a: string) => a.slice(6)), described: (m.attachments || []).filter((a: any) => typeof a === "object" && a?.description).map((a: any) => a.description) })),
    trackers: cases.map((c) => ({ caseId: c.id, title: GUEST_TITLE[c.type] || PB[c.type]?.name?.split(" (")[0] || c.title, steps: c.guest!.steps, current: c.guest!.current, message: c.guest!.message, updatedAt: c.guest!.updatedAt, closed: c.status === "closed" || c.status === "fixed" })),
    verification: v && !v.verifiedAt && v.startedAt ? { pending: true, to: v.to, demo: !!v.demoCode, demoCode: v.demoCode } : null,
    now: world.now,
  };
}

app.get("/api/guest/:rsv", (req, res) => {
  const id = req.params.rsv;
  if (!isRes(id) || !resById(id)) return res.status(404).json({ error: "Reservation not found" });
  res.json(guestView(id));
});
app.get("/api/guest/:rsv/stream", (req, res) => sse(req, res));

app.post("/api/guest/:rsv/message", guestLimiter, wrap(async (req, res) => {
  const id = req.params.rsv;
  if (!isRes(id) || !resById(id)) return res.status(404).json({ error: "Reservation not found" });
  const text = str(req.body?.text, 1500);
  const p = req.body?.photo;
  let photo: { mime: string; data: string } | undefined;
  if (p) {
    const mime = str(p.mime, 40);
    const data = typeof p.data === "string" ? p.data : "";
    if (!ALLOWED_MIME.includes(mime) || !/^[A-Za-z0-9+/=]+$/.test(data.slice(0, 200)) || data.length > 3_500_000) return res.status(400).json({ error: "Photo must be a JPEG, PNG or WebP under 2.5 MB" });
    photo = { mime, data };
  }
  if (!text && !photo) return res.status(400).json({ error: "Empty message" });
  const out = await handleGuestMessage(id, text, { photo });
  res.json({ ...out, view: guestView(id) });
}));

function sendPhoto(res: Response, id: string, owner?: string) {
  const ph = getPhoto(id);
  if (!ph || (owner && ph.resId !== owner)) return res.status(404).json({ error: "Not found" });
  res.setHeader("content-type", ph.mime);
  res.setHeader("cache-control", "private, max-age=3600");
  res.send(Buffer.from(ph.data, "base64"));
}
app.get("/api/guest/:rsv/photo/:id", (req, res) => sendPhoto(res, req.params.id, req.params.rsv));

app.post("/api/guest/:rsv/verify", guestLimiter, wrap(async (req, res) => {
  const id = req.params.rsv;
  if (!isRes(id) || !resById(id)) return res.status(404).json({ error: "Reservation not found" });
  const r = await checkVerification(`guest:${id}`, str(req.body?.code, 12));
  if (!r.ok) {
    const c = openCasesFor(id).find((x) => x.facts.pendingReveal);
    if (c) timeline(c, { actor: "Vonage Verify", kind: "note", text: `Identity check failed: ${r.error}` });
    changed();
    return res.status(401).json({ error: r.error });
  }
  world.verifications[id] = { ...world.verifications[id], verifiedAt: world.now };
  const msg = await releaseAfterVerification(id);
  res.json({ ok: true, message: msg, view: guestView(id) });
}));

app.post("/api/guest/:rsv/verify/resend", authLimiter, wrap(async (req, res) => {
  const id = req.params.rsv;
  if (!isRes(id) || !resById(id)) return res.status(404).json({ error: "Reservation not found" });
  const v = await startVerification(`guest:${id}`, "guest", "backup_code");
  world.verifications[id] = { ...world.verifications[id], purpose: "backup_code", requestId: v.requestId, demoCode: v.demoCode, to: v.to, startedAt: world.now, verifiedAt: undefined };
  changed();
  res.json({ ok: true, to: v.to, demo: !!v.demoCode });
}));

app.get("/api/guest/:rsv/voice-token", guestLimiter, wrap(async (req, res) => {
  const r = resById(req.params.rsv);
  if (!isRes(req.params.rsv) || !r) return res.status(404).json({ error: "Reservation not found" });
  const lang = str(req.query.lang, 5) || r.guest?.preferredLanguage || "en";
  res.json({ ...(await gradiumToken()), voiceId: VOICES[lang] || VOICES.en });
}));
app.post("/api/guest/:rsv/tts", guestLimiter, wrap(async (req, res) => {
  const r = resById(req.params.rsv);
  if (!isRes(req.params.rsv) || !r) return res.status(404).json({ error: "Reservation not found" });
  const text = str(req.body?.text, 1200).replace(/\bArbio\s*$/, "");
  const lang = str(req.body?.lang, 5) || r.guest?.preferredLanguage || "en";
  const wav = await gradiumTTS(text, lang);
  res.setHeader("content-type", "audio/wav");
  res.send(wav);
}));

// ---------------------------------------------------------------- ops API (layers 2 + 3)
const ops = express.Router();
ops.use(requireStaff);

function stats() {
  const open = world.cases.filter((c) => c.status !== "closed");
  const msgs = world.conversations.flatMap((c: any) => c.messages).filter((m: any) => m.date >= iso(SNAPSHOT));
  return {
    openCases: open.length,
    urgent: open.filter((c) => c.priority === "urgent").length,
    slaBreached: open.filter((c) => c.slaDue < world.now && !["fixed"].includes(c.status) && c.timeline.filter((t) => t.actor !== "Baton" && t.actor !== "Radar").length < 2).length,
    guestUpdateOverdue: open.filter((c) => c.flags.includes("guest_update_overdue")).length,
    awaitingReply: open.filter((c) => c.flags.includes("awaiting_reply")).length,
    aiReplies: msgs.filter((m: any) => m.sentBy === "Baton AI").length,
    aiResolved: aiResolved.length,
    guestMessages: msgs.filter((m: any) => m.isIncoming).length,
    prevented: world.prevented.length,
    radar: radarItems.length,
    tasksOpen: world.tasks.filter((t) => ["todo", "in_progress", "blocked"].includes(t.status)).length,
    tasksDone: world.tasks.filter((t) => t.status === "done").length,
    batonByTeam: Object.fromEntries(Object.keys(TEAMS).map((k) => [k, open.filter((c) => c.baton.team === k).length])),
  };
}

ops.get("/state", (_req, res) => {
  res.json({
    now: world.now,
    version,
    cases: world.cases.map(caseView),
    activity: world.activity.slice(0, 80),
    radar: radarItems,
    prevented: world.prevented,
    stats: stats(),
    replay: replayStatus(),
    teams: Object.fromEntries(Object.entries(TEAMS).map(([k, t]) => [k, { label: t.label, short: t.short, color: t.color, does: t.does, hours: t.hours(world.now) }])),
  });
});
ops.get("/stream", (req, res) => sse(req, res));

ops.get("/case/:id", (req, res) => {
  const c = caseById(req.params.id);
  if (!c) return res.status(404).json({ error: "Case not found" });
  const resIds = Array.from(new Set([c.primaryReservationId, ...c.scope.reservationIds].filter(Boolean))) as string[];
  res.json({
    case: caseView(c),
    copilot: copilotFor(c),
    conversations: resIds.map((id) => {
      const r = resById(id);
      return { resId: id, guest: guestName(r), unit: r?.listingName, lang: r?.guest?.preferredLanguage, arrival: r?.arrivalDate, departure: r?.departureDate, channel: r?.channelName, messages: (convByRes(id)?.messages || []).slice(-30) };
    }),
  });
});

ops.get("/photo/:id", (req, res) => sendPhoto(res, req.params.id));

ops.get("/insights", wrap(async (_req, res) => res.json({ ...insights(), clickhouse: await chInsights(world.now) })));
ops.post("/handover", wrap(async (req, res) => res.json(await shiftHandover(Math.max(1, Math.min(24, Number(req.body?.hours) || 12))))));
ops.post("/case/:id/own", (req, res) => {
  const c = caseById(req.params.id);
  if (!c) return res.status(404).json({ error: "Case not found" });
  confirmOwnership(c, staffOf(req)!.name);
  res.json({ ok: true });
});

ops.post("/case/:id/brief", wrap(async (req, res) => {
  const c = caseById(req.params.id);
  if (!c) return res.status(404).json({ error: "Case not found" });
  res.json(await caseBrief(c));
}));
ops.post("/case/:id/draft", wrap(async (req, res) => {
  const c = caseById(req.params.id);
  const resId = str(req.body?.resId, 60) || c?.primaryReservationId || "";
  if (!c || !isRes(resId)) return res.status(404).json({ error: "Not found" });
  res.json(await draftReply(c, resId, str(req.body?.instruction, 400)));
}));
ops.post("/case/:id/assist", wrap(async (req, res) => {
  const c = caseById(req.params.id);
  if (!c) return res.status(404).json({ error: "Case not found" });
  res.json(await liveAssist(c, str(req.body?.transcript, 4000)));
}));
ops.post("/case/:id/send", wrap(async (req, res) => {
  const c = caseById(req.params.id);
  const resId = str(req.body?.resId, 60) || c?.primaryReservationId || "";
  const text = str(req.body?.text, 2000);
  if (!c || !isRes(resId) || !text) return res.status(400).json({ error: "Bad request" });
  const who = staffOf(req)!.name;
  pushMessage(resId, text, { incoming: false, sentBy: who });
  c.flags = c.flags.filter((f) => f !== "awaiting_reply" && f !== "guest_update_overdue");
  c.nextGuestUpdateDue = world.now + 30 * 60_000;
  timeline(c, { actor: who, kind: "message", text: `Sent to ${guestName(resById(resId))}: ${text.replace(/\s+/g, " ").slice(0, 200)}` });
  log({ kind: "staff_message", text: `${who} → ${guestName(resById(resId))}`, caseId: c.id, reservationId: resId, actor: who });
  changed();
  res.json({ ok: true });
}));
ops.patch("/case/:id", wrap(async (req, res) => {
  const c = caseById(req.params.id);
  if (!c) return res.status(404).json({ error: "Case not found" });
  const who = staffOf(req)!.name;
  const { status, priority, note } = req.body || {};
  if (["open", "in_progress", "waiting", "fixed", "closed"].includes(status)) setStatus(c, status, who);
  if (["urgent", "high", "medium", "low"].includes(priority)) { if (priority !== c.priority) { const prev = c.priority; c.priority = priority; timeline(c, { actor: who, kind: "escalation", text: `Priority ${prev} → ${priority}` }); } }
  if (str(note)) timeline(c, { actor: who, kind: "note", text: str(note, 800) });
  recomputeBaton(c);
  changed();
  res.json(caseView(c));
}));
ops.post("/case/:id/task", wrap(async (req, res) => {
  const c = caseById(req.params.id);
  if (!c) return res.status(404).json({ error: "Case not found" });
  const team = str(req.body?.team, 30);
  if (!(team in TEAMS)) return res.status(400).json({ error: "Unknown team" });
  const dueH = Number(req.body?.dueInHours ?? 2);
  const t = addTaskTo(c, { title: str(req.body?.title, 200) || "Task", team: team as any, assignee: str(req.body?.assignee, 80) || undefined, kind: "check", due: world.now + Math.max(0.25, Math.min(240, dueH)) * 3600_000, why: `Added by ${staffOf(req)!.name}` });
  changed();
  res.json(t);
}));
ops.patch("/task/:id", wrap(async (req, res) => {
  const t = taskById(req.params.id);
  if (!t) return res.status(404).json({ error: "Task not found" });
  const who = staffOf(req)!.name;
  const patch: any = {};
  const { status, chosen, result, assignee, blockedReason } = req.body || {};
  if (["todo", "in_progress", "blocked", "done", "cancelled"].includes(status)) patch.status = status;
  if (chosen && t.options?.some((o) => o.id === chosen)) patch.chosen = chosen;
  if (str(result)) patch.result = str(result, 400);
  if (str(assignee)) patch.assignee = str(assignee, 80);
  if (str(blockedReason)) patch.blockedReason = str(blockedReason, 200);

  // Step-up 2FA: money above Guest Communication's limit needs a fresh second factor (Vonage Verify)
  const c = caseById(t.caseId)!;
  const money = t.rule === "G1.compensation" && patch.chosen && patch.chosen !== "none" && c.compensation;
  if (money) {
    const amount = patch.chosen === "smaller" ? Math.round(c.compensation!.suggestedEur * 0.6) : c.compensation!.suggestedEur;
    const total = resById(c.primaryReservationId)?.totalPrice || 0;
    const pct = total ? (amount / total) * 100 : 0;
    const aboveLimit = amount > COMPENSATION.gcMaxEur || pct > COMPENSATION.gcMaxPctOfStay;
    if (aboveLimit) {
      const key = `stepup:${staffOf(req)!.email}:${t.id}`;
      const otp = str(req.body?.otp, 12);
      if (!otp) {
        const v = await startVerification(key, "staff", "approve_compensation");
        timeline(c, { actor: "Vonage Verify", kind: "note", text: `Step-up 2FA requested from ${who} to approve ${amount} EUR (above the GC limit)`, why: "Money above limits needs a second factor at the moment of approval" });
        changed();
        return res.status(428).json({ stepUp: true, to: v.to, demoCode: v.demoCode, amount, error: "Step-up verification required" });
      }
      const ok = await checkVerification(key, otp);
      if (!ok.ok) {
        timeline(c, { actor: "Vonage Verify", kind: "note", text: `Step-up 2FA failed for ${who}: ${ok.error}` });
        changed();
        return res.status(401).json({ error: ok.error || "Code not accepted" });
      }
      timeline(c, { actor: who, kind: "note", text: `Approved ${amount} EUR above the GC limit, confirmed with step-up 2FA (Vonage Verify)`, why: "Logged with identity proof for Guest Experience / Finance" });
    }
    c.compensation!.offeredEur = amount;
  }

  // when a hold task is completed by a person, put the hold in the calendar too
  setTask(t, patch, who);
  if (patch.status === "done" && t.tags.some((g) => g.startsWith("hold:"))) {
    const [, unitId, from, to] = t.tags.find((g) => g.startsWith("hold:"))!.split(":");
    if (!world.reservations.some((r: any) => r.resourceId === `hold-${unitId}-${from}`)) {
      world.reservations.push({ resourceId: `hold-${unitId}-${from}`, unitResourceId: unitId, channelName: "hold", listingName: unitById(unitId)?.profile?.name, lifecycleState: "confirmed", paymentState: "paid", arrivalDate: from, departureDate: to, checkInTime: "15:00", checkOutTime: "11:00", reservationCreatedAt: iso(world.now), guest: { fullName: "HOLD", composition: { numberOfGuests: 2 } }, pricing: {}, operationalData: {} });
    }
  }
  changed();
  res.json(t);
}));

ops.post("/lookup", wrap(async (req, res) => {
  const q = str(req.body?.query, 300);
  const out: any = await tavilySearch(q);
  const caseId = str(req.body?.caseId, 20);
  const c = caseId ? caseById(caseId) : undefined;
  if (c && out.results?.length) timeline(c, { actor: staffOf(req)!.name, kind: "note", text: `Looked up "${q}" (Tavily): ${out.answer ? out.answer.slice(0, 200) : out.results[0].title}` });
  changed();
  res.json(out);
}));

ops.post("/clock", wrap(async (req, res) => {
  const action = str(req.body?.action, 20);
  if (typeof req.body?.autoStaff === "boolean") world.replay.autoStaff = req.body.autoStaff;
  if (typeof req.body?.speed === "number") world.replay.speed = Math.max(5, Math.min(240, req.body.speed));
  if (action === "reset") { boot(); world.replay.playing = false; }
  if (action === "play") world.replay.playing = true;
  if (action === "pause") world.replay.playing = false;
  if (action === "advance") await advanceTo(world.now + Math.max(1, Math.min(24 * 60, Number(req.body?.minutes) || 30)) * 60_000);
  if (action === "next") {
    const ev = replayStatus().next[0];
    if (ev) await advanceTo(Math.max(ev.at, world.now + 60_000));
  }
  if (action === "to") {
    const t = Date.parse(str(req.body?.at, 40));
    if (t && t > world.now) await advanceTo(Math.min(t, world.now + 8 * 86_400_000));
  }
  changed();
  res.json(replayStatus());
}));

/** Let the AI catch up: send the drafted replies to every guest waiting at 10:00. */
ops.post("/inbox/catch-up", wrap(async (_req, res) => {
  const n = await catchUpInbox();
  changed();
  res.json({ replied: n });
}));

ops.get("/playbooks", (_req, res) => {
  res.json({
    playbooks: PLAYBOOKS.map(({ open, onTask, lookups, detect, ...p }) => ({ ...p, detect: detect?.source, live: world.cases.filter((c) => c.type === p.key).length })),
    rules: GLOBAL_RULES,
    teams: Object.values(TEAMS).map((t) => ({ key: t.key, label: t.label, does: t.does, color: t.color, hours: t.hours(world.now) })),
    compensation: COMPENSATION,
  });
});

ops.get("/people", (_req, res) => {
  const names = new Set(world.tasks.map((t) => t.assignee).filter(Boolean));
  res.json(world.people.filter((p: any) => ["Employee", "Technician", "Cleaner", "Team"].includes(p.type)).map((p: any) => ({ name: p.name, type: p.type, description: p.description, availability: p.attributes?.availability, hasTasks: names.has(p.name) })));
});

ops.get("/field/:person", (req, res) => {
  const person = decodeURIComponent(req.params.person).slice(0, 80);
  const tasks = world.tasks.filter((t) => t.assignee === person).map((t) => {
    const c = caseById(t.caseId)!;
    return { ...t, case: { id: c.id, title: c.title, priority: c.priority, scope: c.scope.label, status: c.status } };
  }).sort((a, b) => Number(["done", "cancelled"].includes(a.status)) - Number(["done", "cancelled"].includes(b.status)) || (a.due ?? 0) - (b.due ?? 0));
  res.json({ person, tasks, now: world.now });
});

ops.get("/reservations", (_req, res) => {
  res.json(world.units.map((u: any) => ({
    unit: u.resourceId, name: u.profile.name, city: resolveUnit(u)?.cityName,
    reservations: reservationsOfUnit(u.resourceId).filter((r: any) => r.departureDate >= "2026-11-21" && r.arrivalDate <= "2026-12-12").map((r: any) => ({ id: r.resourceId, guest: guestName(r), from: r.arrivalDate, to: r.departureDate, channel: r.channelName, state: r.lifecycleState, payment: r.paymentState })),
    blocked: world.cases.filter((c) => c.status !== "closed" && c.flags.includes("unit_blocked") && c.scope.unitIds.includes(u.resourceId)).map((c) => ({ caseId: c.id, from: c.facts.blockedFrom, to: c.facts.blockedTo })),
  })));
});

app.use("/api/ops", ops);

// ---------------------------------------------------------------- the play loop
setInterval(async () => {
  if (!world.replay.playing) return;
  const end = at("2026-12-05", "00:00");
  if (world.now >= end) { world.replay.playing = false; changed(); return; }
  await advanceTo(Math.min(end, world.now + world.replay.speed * 60_000));
}, 1000);

// ---------------------------------------------------------------- static frontend
const dist = path.resolve(process.cwd(), "web", "dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: PROD ? "1h" : 0 }));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

Promise.all([initLLM(), initClickHouse()]).finally(() => {
  app.listen(PORT, () => console.log(`[baton] API on http://localhost:${PORT} · snapshot ${new Date(world.now).toISOString()} · ${world.cases.length} cases`));
});
