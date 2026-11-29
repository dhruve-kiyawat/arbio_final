// Vonage Verify v2: two-factor authentication.
// Triggers: (1) staff login to the ops console, (2) the guest agent is about to reveal a door or
// key box code. Delivery: SMS via Vonage Verify. Verification: we check the code with Vonage.
// Result: access granted / denied. Without keys we run in demo mode and say so on screen.
import crypto from "node:crypto";

const API = "https://api.nexmo.com/v2/verify";

type Pending = { requestId?: string; demoCode?: string; to: string; tries: number; startedAt: number; purpose: string };
const pending = new Map<string, Pending>();

export const vonageEnabled = () => !!(process.env.VONAGE_API_KEY && process.env.VONAGE_API_SECRET);
const purposeLocale = (_purpose: string) => (process.env.VONAGE_LOCALE || "en-gb").toLowerCase();

const auth = () => "Basic " + Buffer.from(`${process.env.VONAGE_API_KEY}:${process.env.VONAGE_API_SECRET}`).toString("base64");
const mask = (n: string) => (n ? `+${n.slice(0, 2)} ••• ${n.slice(-3)}` : "demo");

export async function startVerification(key: string, kind: "staff" | "guest", purpose: string, opts: { simulated?: boolean } = {}) {
  const to = (kind === "staff" ? process.env.STAFF_2FA_PHONE : process.env.GUEST_2FA_PHONE) || "";
  const live = vonageEnabled() && to && !opts.simulated;
  if (!live) {
    const demoCode = String(crypto.randomInt(100000, 999999));
    pending.set(key, { demoCode, to, tries: 0, startedAt: Date.now(), purpose });
    return { demoCode, to: mask(to), requestId: undefined as string | undefined };
  }
  const prev = pending.get(key);
  if (prev?.requestId && Date.now() - prev.startedAt > 30_000) {
    await fetch(`${API}/${prev.requestId}`, { method: "DELETE", headers: { authorization: auth() } }).catch(() => {});
  }
  const r = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth() },
    body: JSON.stringify({
      brand: (process.env.VONAGE_BRAND || "Arbio").slice(0, 18),
      code_length: 6,
      // SMS first; if the code is not entered within 60s, Vonage calls and reads it out
      // (a guest in a dark staircase with 8% battery may not see the SMS)
      channel_timeout: 60,
      locale: purposeLocale(purpose),
      workflow: process.env.VONAGE_VOICE_FALLBACK === "0" ? [{ channel: "sms", to }] : [{ channel: "sms", to }, { channel: "voice", to }],
    }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.request_id) {
    throw new Error(`Vonage Verify: ${j.title || r.status}${j.detail ? ` – ${j.detail}` : ""}`);
  }
  pending.set(key, { requestId: j.request_id, to, tries: 0, startedAt: Date.now(), purpose });
  return { requestId: j.request_id as string, to: mask(to), demoCode: undefined as string | undefined };
}

export async function checkVerification(key: string, code: string): Promise<{ ok: boolean; error?: string }> {
  const p = pending.get(key);
  if (!p) return { ok: false, error: "No verification in progress. Request a new code." };
  if (!/^\d{4,10}$/.test(code)) return { ok: false, error: "Enter the digits from the SMS." };
  p.tries++;
  if (p.tries > 5) {
    pending.delete(key);
    return { ok: false, error: "Too many attempts. Request a new code." };
  }
  if (p.demoCode) {
    const ok = crypto.timingSafeEqual(Buffer.from(p.demoCode), Buffer.from(code.padEnd(p.demoCode.length, "x").slice(0, p.demoCode.length)));
    if (ok) pending.delete(key);
    return ok ? { ok } : { ok: false, error: "Wrong code." };
  }
  const r = await fetch(`${API}/${p.requestId}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth() },
    body: JSON.stringify({ code }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (r.ok && (j.status === "completed" || r.status === 200)) {
    pending.delete(key);
    return { ok: true };
  }
  if (r.status === 404 || r.status === 410) pending.delete(key);
  return { ok: false, error: j.title || j.detail || `Verification failed (${r.status})` };
}

export function demoCodeFor(key: string) {
  return pending.get(key)?.demoCode;
}
