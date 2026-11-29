// Layer 1: the guest agent. Understand → route to a case → let the PLAYBOOK decide →
// write the reply in the guest's language. The language model never decides what we do or
// promise; it only understands and phrases. Every promise comes from the playbook brief.
import type { Case, Understanding } from "./types.js";
import {
  world, resById, unitById, resolveUnit, convByRes, nextId, log, hhmm, guestName, iso, ymd, tasksOf, dayLabel,
} from "./store.js";
import { PB, PLAYBOOKS, type Brief, relocationDecision } from "./playbook/playbooks.js";
import { openCase, scopeFor, timeline, escalate, addFlag, guestUpdate, setStatus, setTask, openCasesFor, changed, recomputeBaton, activeTasks, addTaskTo } from "./engine.js";
import { llmJSON, llmText, llmStatus, decide, yesNo } from "./llm.js";
import { TEAMS, GLOBAL_RULES, COMPENSATION, bump } from "./playbook/ontology.js";

/** Below this calibrated confidence the AI does not guess the case type: a person decides. */
const UNSURE = Number(process.env.TRIAGE_MIN_CONFIDENCE || 0.4);
import { startVerification } from "./integrations/vonage.js";
import { tavilySearch, tavilyEnabled } from "./integrations/tavily.js";
import { useGeneral, generalOpen } from "./playbook/general.js";
import { EMERGENCY_RX } from "./playbook/playbooks.js";
import { savePhoto, getPhoto, analysePhoto, PHOTO_TO_CASE, type PhotoAnalysis } from "./vision.js";
import { track } from "./integrations/clickhouse.js";
import { knowledgeText } from "./facts.js";

// ---------------------------------------------------------------- understanding
const DETECT_ORDER = ["emergency", "pests", "mould", "smoke_detector", "access", "heating_unit", "wifi", "noise", "not_clean", "broken_item", "parking", "extension", "turnover", "pets", "item_request", "compensation", "info"];

export function detectLanguage(text: string, fallback = "en") {
  const t = ` ${text.toLowerCase()} `;
  const score = (re: RegExp) => (t.match(re) || []).length;
  const s = {
    de: score(/ (und|ist|nicht|wir|der|die|das|können|bitte|hallo|danke|unsere?|gibt|noch|mit|auch|kein|falls|möchte) /g),
    it: score(/ (sarebbe|grazie|possibile|anche|il|nostro|volo|arriveremo|verso|va bene|lo stesso|una?|per|siamo) /g),
    fr: score(/ (nous|merci|est|pas|bonjour|avec|une?|les|dans|pour|je|suis) /g),
    es: score(/ (hola|gracias|estamos|tenemos|dónde|donde|el|los|para|una?|que|muy) /g),
    en: score(/ (the|and|is|we|you|it|not|can|please|our|any|there|what|with) /g),
  } as Record<string, number>;
  const best = Object.entries(s).sort((a, b) => b[1] - a[1])[0];
  return best[1] >= 2 ? best[0] : fallback;
}

export function rulesUnderstand(text: string, res: any): Understanding {
  const ru = res ? resolveUnit(res.unitResourceId) : null;
  let caseType = "info";
  for (const k of DETECT_ORDER) {
    if (PB[k]?.detect?.test(text)) { caseType = k; break; }
  }
  if (/any news|any update|hello\?\?|gibt es eine antwort|still nothing|noch immer|immer noch|novit|what is going on/i.test(text) && caseType === "info") caseType = "followup";
  if (/it is back|it's back|works again|it works now|we are in|i'?m in\b|i am in\b|got in|inside now|funktioniert wieder|all good now/i.test(text)) caseType = "followup";
  if (caseType === "heating_unit" && /central heating of the building/i.test(ru?.technical?.heating || "")) caseType = "building_outage";
  const sig: string[] = [];
  if (/son|daughter|child|kid|baby|year old|tochter|sohn|kinder|enfant|figlia/i.test(text)) sig.push("child");
  if (/asthma|inhaler|sick|fever|runny nose|breath|doctor|ill\b|cough|krank/i.test(text)) sig.push("health");
  if (/gas smell|fire|smoke coming|locked inside|emergency|notfall|unconscious/i.test(text)) sig.push("danger");
  if (/cold|freez|15 degrees|kalt|froid|getting colder/i.test(text)) sig.push("cold");
  if (/client call|meeting|on calls|work from/i.test(text)) sig.push("work_call");
  if (/battery|\d+%/i.test(text)) sig.push("low_phone_battery");
  const asks: string[] = [];
  if (/hotel/i.test(text)) asks.push("hotel");
  if (/move|another apartment|other apartment|another flat|umziehen|déménager/i.test(text)) asks.push("move");
  if (/money back|refund|compensation|% back|something back|geld zurück|stornieren|cancel/i.test(text)) asks.push(/stornieren|cancel/i.test(text) ? "cancel" : "refund");
  const confirmsFixed = /it is back|it's back|works again|it works now|we are in|i'?m in\b|i am in\b|got in|inside now|funktioniert wieder|all good now/i.test(text);
  const sentiment = /\?\?|!!|not ok|disgust|unacceptable|never|nobody/i.test(text) ? "frustrated" : sig.length ? "worried" : "calm";
  return {
    caseType, language: detectLanguage(text, res?.guest?.preferredLanguage || "en"), summary: text.slice(0, 160),
    urgencySignals: sig, asks, confirmsFixed, sentiment: sentiment as any,
    entities: /reset|did it|again|wieder/i.test(text) ? { resetTried: "yes" } : {}, source: "rules",
  };
}

/** Gemini Decision 1 triage: every question about the message in one pass, as calibrated probabilities. */
async function triage(text: string, res: any, history: string, openCases: Case[], rules: Understanding): Promise<Understanding> {
  const ru = res ? resolveUnit(res.unitResourceId) : null;
  const caseTypes: Record<string, string> = {};
  for (const p of PLAYBOOKS) if ((p.open || p.key === "info") && p.key !== "unclear") caseTypes[p.key] = p.description;
  caseTypes.followup = "asks for news, answers, thanks, or confirms something about a problem already reported";
  const LANGS: Record<string, string> = { en: "English", de: "German", fr: "French", it: "Italian", es: "Spanish", pt: "Portuguese", other: "another language" };
  const questions = {
    case_type: { type: "choice", instructions: "What is the main reason for the NEW guest message? If it only asks for news about an open case, choose followup.", criteria: caseTypes },
    language: { type: "choice", instructions: "Language the NEW message is written in", criteria: LANGS },
    urgency: { type: "score", instructions: "How urgent is it for the guest right now?", criteria: ["can wait a day", "same working day", "within 2 hours", "at once"] },
    sentiment: { type: "choice", instructions: "The guest's mood in the NEW message", criteria: { calm: "calm or friendly", worried: "worried", frustrated: "frustrated or impatient", angry: "angry or threatening" } },
    danger: yesNo("Is anyone in immediate danger (fire, gas, locked in, medical emergency)?"),
    child: yesNo("Is a child or baby affected?"),
    health: yesNo("Does the guest mention a health problem (illness, asthma, injury, bites)?"),
    cold: yesNo("Is the guest cold (no heating, cold flat, cold water)?"),
    wants_move: yesNo("Does the guest ask to move to another flat or for a hotel?"),
    wants_money: yesNo("Does the guest ask for money back, a refund or compensation?"),
    wants_cancel: yesNo("Does the guest want to cancel the booking?"),
    confirms_fixed: yesNo("Does the guest say the problem is solved now or they got in?"),
    tried_fix: yesNo("Did the guest already try the suggested fix (reset, restart, waiting)?"),
    work_call: yesNo("Does the guest need the flat or internet for work today?"),
  };
  const input = [
    `Flat: ${ru?.name ?? "?"} (heating: ${ru?.technical?.heating ?? "?"}).`,
    `Open cases for this guest: ${openCases.map((c) => `${c.type} (${c.title})`).join("; ") || "none"}.`,
    `Conversation so far:\n${history}`,
    `NEW MESSAGE:\n${text}`,
  ].join("\n");
  const started = Date.now();
  const a = await decide(input, questions);
  const p = (k: string) => a[k]?.noul ?? 0;
  const ct = a.case_type;
  const alternatives = Object.entries(ct?.probabilities || {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([type, pr]) => ({ type, p: pr }));
  let caseType = ct?.choice || rules.caseType;
  // a confident rule (e.g. "central heating of the building") refines, never overrides, the model
  if (caseType === "heating_unit" && rules.caseType === "building_outage") caseType = "building_outage";
  const sig: string[] = [];
  if (p("child") > 0.5) sig.push("child");
  if (p("health") > 0.5) sig.push("health");
  if (p("danger") > 0.5) sig.push("danger");
  if (p("cold") > 0.5) sig.push("cold");
  if (p("work_call") > 0.5) sig.push("work_call");
  const asks: string[] = [];
  if (p("wants_move") > 0.5) asks.push(/hotel/i.test(text) ? "hotel" : "move");
  if (p("wants_money") > 0.5) asks.push("refund");
  if (p("wants_cancel") > 0.5) asks.push("cancel");
  const lang = a.language?.choice && a.language.choice !== "other" ? a.language.choice : rules.language;
  return {
    caseType,
    language: lang,
    summary: text.replace(/\s+/g, " ").slice(0, 200),
    urgencySignals: Array.from(new Set([...sig, ...rules.urgencySignals.filter((s) => s === "low_phone_battery")])),
    asks: Array.from(new Set([...asks, ...rules.asks.filter((x) => x === "hotel" && asks.includes("move"))])),
    confirmsFixed: p("confirms_fixed") > 0.6,
    sentiment: (a.sentiment?.choice as any) || rules.sentiment,
    entities: p("tried_fix") > 0.5 ? { resetTried: "yes" } : {},
    source: "decision",
    confidence: ct?.confidence,
    alternatives,
    signals: Object.fromEntries(Object.entries(a).filter(([, v]) => v.type === "noul").map(([k, v]) => [k, Math.round((v.noul ?? 0) * 100) / 100])),
    urgency: a.urgency?.score,
    ms: Date.now() - started,
  };
}

async function understand(text: string, res: any, history: string, openCases: Case[]): Promise<Understanding> {
  const rules = rulesUnderstand(text, res);
  if (!llmStatus().enabled) return rules;
  if (llmStatus().decisionModel) {
    try { return await triage(text, res, history, openCases, rules); } catch { /* fall through to the text model */ }
  }
  const types = PLAYBOOKS.filter((p) => p.open || p.key === "info").map((p) => `${p.key}: ${p.description}`).join("\n");
  const ru = res ? resolveUnit(res.unitResourceId) : null;
  try {
    const out = await llmJSON<any>(
      `You classify guest messages for Arbio, a short-term rental operator. Return JSON only.
caseType must be one of the playbook keys below, or "followup" when the guest asks for news, answers, or confirms something about an already open case.
Playbooks:
${types}
building_outage: use instead of heating_unit when the flat has central heating/hot water of the building.
Flat heating: ${ru?.technical?.heating || "unknown"}; boiler: ${ru?.technical?.boiler || "unknown"}.
Open cases for this guest: ${openCases.map((c) => `${c.id} ${c.type}: ${c.title}`).join("; ") || "none"}.
urgencySignals from: child, health, danger, cold, work_call, low_phone_battery. asks from: hotel, move, refund, cancel, compensation, late_checkout, early_checkin, extend, item, parking, info.
language: ISO 639-1 of the guest's message.`,
      `Conversation so far:\n${history}\n\nNEW MESSAGE:\n${text}`,
      {
        type: "object",
        properties: {
          caseType: { type: "string" }, language: { type: "string" }, summary: { type: "string" },
          urgencySignals: { type: "array", items: { type: "string" } }, asks: { type: "array", items: { type: "string" } },
          confirmsFixed: { type: "boolean" }, sentiment: { type: "string", enum: ["calm", "worried", "frustrated", "angry"] },
          resetTried: { type: "boolean" },
        },
        required: ["caseType", "language", "summary", "urgencySignals", "asks", "confirmsFixed", "sentiment"],
      },
      "fast",
    );
    const known = new Set([...PLAYBOOKS.map((p) => p.key), "followup", "building_outage"]);
    let caseType = known.has(out.caseType) ? out.caseType : rules.caseType;
    if (caseType === "heating_unit" && rules.caseType === "building_outage") caseType = "building_outage";
    return {
      caseType, language: out.language || rules.language, summary: out.summary || rules.summary,
      urgencySignals: Array.from(new Set([...(out.urgencySignals || []), ...rules.urgencySignals])),
      asks: Array.from(new Set([...(out.asks || []), ...rules.asks])),
      confirmsFixed: !!out.confirmsFixed || rules.confirmsFixed, sentiment: out.sentiment || rules.sentiment,
      entities: { ...(out.resetTried ? { resetTried: "yes" } : {}), ...rules.entities }, source: "gemini",
    };
  } catch {
    return rules;
  }
}

// ---------------------------------------------------------------- conversation helpers
export function pushMessage(resId: string, body: string, from: { incoming: boolean; sentBy: string | null; automation?: boolean; at?: number; attachments?: string[] }) {
  let conv = convByRes(resId);
  const res = resById(resId);
  if (!conv) {
    conv = {
      id: `conv-${resId}`, source: "channel_manager", reservationResourceId: resId, type: res?.channelName || "direct",
      recipientName: guestName(res), hasUnreadMessages: false, latestActivityAt: iso(world.now), messages: [],
    };
    world.conversations.push(conv);
  }
  const m = {
    id: nextId("msg"), conversationId: conv.id, body, isIncoming: from.incoming, isSeen: false, status: "sent",
    communicationType: conv.type, isAutomation: !!from.automation, date: iso(from.at ?? world.now), attachments: from.attachments || [], sentBy: from.sentBy,
  };
  conv.messages.push(m);
  conv.latestActivityAt = m.date;
  conv.hasUnreadMessages = from.incoming;
  track({
    sim: from.at ?? world.now, reservationId: resId, actor: from.sentBy || guestName(res), text: body,
    kind: from.incoming ? "guest_message" : from.sentBy === "Baton AI" ? "ai_reply" : from.automation ? "auto_message" : "staff_message",
  });
  return m;
}

export function historyText(resId: string, n = 12) {
  const conv = convByRes(resId);
  // always in Berlin time: the data pack stores +01:00 stamps, our own messages are UTC
  return (conv?.messages || []).slice(-n).map((m: any) => { const t = new Date(m.date).getTime(); return `[${dayLabel(t)} ${hhmm(t)}] ${m.isIncoming ? "GUEST" : m.sentBy || "Arbio"}: ${m.body}`; }).join("\n");
}

// ---------------------------------------------------------------- reply writing
export const LANG_NAME: Record<string, string> = { en: "English", de: "German", fr: "French", it: "Italian", es: "Spanish", pt: "Portuguese", pl: "Polish", nl: "Dutch", tr: "Turkish" };
export const FORMAL: Record<string, string> = { de: 'Address the guest formally with "Sie".', fr: 'Use "vous".', it: 'Use the formal "Lei".', es: 'Use "usted".' };

/** The language a guest actually writes in (the booking's preferred language is only the fallback). */
const lastLang: Record<string, string> = {};
export function guestLanguage(resId: string) {
  if (lastLang[resId]) return lastLang[resId];
  const res = resById(resId);
  const lastIn = (convByRes(resId)?.messages || []).filter((m: any) => m.isIncoming).at(-1)?.body;
  return lastIn ? detectLanguage(lastIn, res?.guest?.preferredLanguage || "en") : res?.guest?.preferredLanguage || "en";
}

async function writeReply(res: any, u: Understanding, brief: Brief, c?: Case): Promise<string> {
  const name = res?.guest?.firstName || "";
  const fallback = () => {
    const greet = u.language === "de" ? `Hallo ${name},` : u.language === "it" ? `Ciao ${name},` : u.language === "fr" ? `Bonjour ${name},` : u.language === "es" ? `Hola ${name},` : `Hi ${name},`;
    return `${greet}\n\n${brief.say.join(" ")}\n\nArbio`;
  };
  if (!llmStatus().enabled || !brief.say.length) return fallback();
  const langName = LANG_NAME[u.language] || "the language of the guest's last message";
  const formal = FORMAL[u.language] || "";
  try {
    return await llmText(
      `You write chat replies to guests of Arbio (furnished apartments in Berlin and Vienna).
Write the whole reply in ${langName}, the language the guest writes in. ${formal} 2 to 6 short sentences. Warm, calm, concrete, no corporate filler, no emojis, no markdown. Spelling and grammar must be flawless.
Use ONLY the facts and promises in BRIEF. You may reorder and rephrase them, never add new promises, times, amounts or facts.
Never mention: ${(brief.dontSay || []).join("; ") || "internal teams, other guests, owners"}.
Start with the guest's first name. End with "Arbio".`,
      `Guest: ${guestName(res)}. Mood: ${u.sentiment}. Their message summary: ${u.summary}
Case: ${c ? `${c.title} (status ${c.status})` : "none"}.
BRIEF (must all be covered):
- ${brief.say.join("\n- ")}`,
      0.3,
      "fast",
    );
  } catch {
    return fallback();
  }
}

// ---------------------------------------------------------------- routing
function startCase(type: string, res: any, u: Understanding, text: string): { c: Case; brief: Brief } {
  const pb = PB[type];
  const ru = resolveUnit(res.unitResourceId)!;
  const c = openCase({
    type,
    title: `${pb.name.split(" (")[0]} · ${ru.name}`,
    summary: u.summary,
    priority: pb.basePriority,
    scope: scopeFor(pb.scope === "unit" ? "unit" : "reservation", { unitIds: [ru.id], reservationIds: [res.resourceId], label: pb.scope === "unit" ? ru.name : `${guestName(res)} · ${ru.name}` }),
    primaryReservationId: res.resourceId,
    source: "guest",
    guestSteps: pb.guestSteps,
    actor: u.source === "decision" ? "AI agent (Decision 1)" : u.source === "gemini" ? "AI agent (Gemini)" : "AI agent",
    why: u.source === "decision"
      ? `Gemini Decision 1: "${u.caseType}" ${Math.round((u.confidence ?? 0) * 100)}%${u.alternatives?.[1] ? `, next "${u.alternatives[1].type}" ${Math.round(u.alternatives[1].p * 100)}%` : ""}. Urgency ${u.urgency?.toFixed(1) ?? "?"}/3. Signals: ${u.urgencySignals.join(", ") || "none"}.`
      : `Classified as "${type}" (${u.source}). Signals: ${u.urgencySignals.join(", ") || "none"}.`,
    facts: { history: historyText(res.resourceId, 20) },
  });
  for (const s of u.urgencySignals) addFlag(c, s);
  const brief = useGeneral(type, res.resourceId) ? generalOpen(type, { c, res, ru, u, text }) : pb.open ? pb.open({ c, res, ru, u, text }) : { say: [], handover: true };
  if (u.asks.includes("hotel") || u.asks.includes("move")) {
    if (!tasksOf(c.id).some((t) => t.rule === "relocate.decide")) relocationDecision(c, res, ru, "Guest asked to move / for a hotel");
  }
  if (brief.resolvedByAI && !activeTasks(c).some((t) => t.team !== "central_ops")) {
    setStatus(c, "waiting", "AI agent", "Answered by the AI agent, waiting for the guest to confirm");
  }
  if (brief.handover) c.flags.includes("needs_human") || c.flags.push("needs_human");
  recomputeBaton(c);
  return { c, brief };
}

function followUp(c: Case, res: any, u: Understanding, text: string): Brief {
  const ru = resolveUnit(res.unitResourceId);
  const say: string[] = [];
  timeline(c, { actor: "Guest", kind: "message", text: text.slice(0, 200) });
  if (u.urgencySignals.includes("health") || (u.urgencySignals.includes("child") && c.flags.includes("child"))) {
    escalate(c, "urgent", "Guest reports a health problem in a child (rule: illness → urgent)");
    addFlag(c, "health");
  }
  if (u.confirmsFixed) {
    if (c.type === "access") {
      guestUpdate(c, 3, "You're inside.");
      say.push("Great, I am glad you are in. Welcome!");
      const bat = tasksOf(c.id).find((t) => t.rule === "access.batteries" && t.status !== "done");
      if (bat) say.push("We will change the battery of the door lock tomorrow, so the keypad works again with your personal code. Until then please use the key.");
      tasksOf(c.id).filter((t) => t.rule === "access.standby" && t.status !== "done").forEach((t) => setTask(t, { status: "done", result: "Guest got in with the backup key" }, "AI agent"));
    } else {
      setStatus(c, "fixed", "AI agent", "Guest confirmed the fix");
      guestUpdate(c, (c.guest?.steps.length || 1) - 1, "Fixed and confirmed by you.");
      say.push("Thank you for letting me know, I am glad it works again.");
      if (c.compensation && c.compensation.approver === "guest_comm") {
        say.push(`As an apology for the trouble we will refund ${c.compensation.suggestedEur} EUR to you in the next days.`);
        const t = tasksOf(c.id).find((x) => x.rule === "G1.compensation" && x.status !== "done");
        if (t) setTask(t, { status: "done", chosen: "offer", result: `Offered ${c.compensation.suggestedEur} EUR (within GC limits) after the fix` }, "AI agent", "G1: compensation after the fix, within GC limits");
        c.compensation.offeredEur = c.compensation.suggestedEur;
      } else if (c.compensation) {
        say.push("A colleague will also come back to you about a gesture for the trouble.");
      }
      if (!activeTasks(c).length) setStatus(c, "closed", "AI agent", "Fix confirmed and guest told (G4)");
    }
    return { say, handover: false };
  }
  const guestLeft = c.flags.includes("unit_blocked") && c.primaryReservationId === res.resourceId;
  if (guestLeft && (u.asks.includes("hotel") || u.asks.includes("refund") || u.asks.includes("compensation"))) {
    // the guest already left the flat (pests): no relocation, just the money, said plainly
    say.push("You do not have to come back to the flat. We refund your last night.");
    say.push(`Your hotel (${(text.match(/\d{2,4}\s?(EUR|€)/i) || ["the receipt amount"])[0]}): our Guest Experience team confirms the reimbursement, at the latest on Monday. Please keep the receipt.`);
    if (/key/i.test(text)) say.push("Leaving the keys on the table is fine, thank you.");
    return { say, handover: true };
  }
  if (u.asks.includes("hotel") || u.asks.includes("move")) {
    const decided = tasksOf(c.id).filter((t) => t.rule === "relocate.decide" && t.status === "done" && t.chosen).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (decided && decided.chosen !== "stay") {
      say.push(c.facts.relocationOutcome || "We have decided: you will not stay in the cold. A colleague sends you the details shortly.");
    } else {
      let t = tasksOf(c.id).filter((t) => t.rule === "relocate.decide" && !["done", "cancelled"].includes(t.status)).at(-1);
      if (!t) { relocationDecision(c, res, ru, "Guest asked to move / for a hotel"); t = tasksOf(c.id).filter((x) => x.rule === "relocate.decide").at(-1)!; }
      escalate(c, c.flags.includes("child") || c.flags.includes("health") ? "urgent" : "high", "Guest asked to move / for a hotel");
      say.push(`I understand. I have asked our manager on duty to decide about tonight right now, you will have an answer by ${hhmm(Math.max(t.due!, world.now + 30 * 60_000))}.`);
      if (c.facts.relocation?.best) say.push("We are holding another flat for you while we decide.");
      if (/pay later|we would pay/i.test(text)) say.push("Please do not book anything yourself yet, we will come back to you first.");
    }
  }
  if (u.asks.includes("refund") || u.asks.includes("compensation")) {
    if (c.compensation?.offeredEur) say.push(`We have already arranged a refund of ${c.compensation.offeredEur} EUR for this, you will see it on your booking within a few days.`);
    else say.push(c.compensation ? "We will make this up to you. Our team confirms the amount once the problem is solved." : "I have passed your request for compensation to the team that decides it.");
  }
  if (u.asks.includes("cancel") && c.type === "pets") {
    addTaskTo2(c, "Cancel free of charge and refund in full (listing error)", "central_ops", "Felix Brandt", "refund");
    say.push("Of course. I have asked our team to cancel your booking free of charge, you will get a full refund and a confirmation from the platform.");
    guestUpdate(c, 1, "Free cancellation in progress.");
  }
  if (c.type === "broken_item" && /wash|kit|laundr|clean clothes/i.test(text) && c.facts.laundromat) {
    say.push(`For your kits: ${c.facts.laundromat}`);
  }
  if (!say.length) {
    const next = guestFacingNext(c, res.resourceId);
    say.push(`Here is where we are: ${(c.guest?.message || "we are working on it.").replace(/\s*Next update by \d\d:\d\d\.?/, "")}`);
    if (next) say.push(`Next: ${next.text}${next.due && !/\d\d:\d\d/.test(next.text) ? ` (by ${hhmm(next.due)}${ymd(next.due) !== ymd(world.now) ? `, ${dayLabel(next.due)}` : ""})` : ""}.`);
    c.nextGuestUpdateDue = world.now + 30 * 60_000;
    say.push(`I will update you again by ${hhmm(c.nextGuestUpdateDue)} at the latest.`);
  }
  return { say, handover: c.flags.includes("needs_human") };
}

/** The next step a guest should hear about. Internal work (data fixes, approvals, owner calls) stays internal. */
const GUEST_STEP: [RegExp, (t: any) => string][] = [
  [/^heat\.call_technician/, () => "our colleague is confirming the technician's visit"],
  [/^heat\.repair_today/, (t) => `the technician comes today at ${hhmm(t.due)}`],
  [/^heat\.repair_monday/, (t) => `the repair is planned for ${dayLabel(t.due)} ${hhmm(t.due)}`],
  [/^heat\.second_heater/, () => "a second heater is on its way to you"],
  [/^relocate\.decide/, () => "our manager on duty decides about tonight with you"],
  [/^clean\.return_visit/, () => "the cleaner comes back to finish the flat"],
  [/^bld\.check_back/, () => "we check that heating and hot water are back"],
  [/^bld\.heaters/, () => "electric heaters are brought to your flat"],
  [/^wifi\.repair/, () => "a technician checks the line on the next working day"],
  [/^smoke\.replace/, () => "a new smoke detector is brought and installed"],
  [/^turnover\.cleaner/, () => "we message you the moment the cleaning is finished"],
  [/^item\.cot/, () => "the cot is set up before you arrive"],
  [/^item\.chair/, () => "we get a high chair for you"],
  [/^access\.batteries|^lock\.batteries/, () => "we change the battery of the door lock"],
  [/^ext\.book/, () => "our team confirms the extension and the price"],
  [/^G1\.compensation/, () => "a colleague comes back to you about a gesture"],
  [/^pests\.relocate/, () => "we confirm your new flat"],
];
function guestFacingNext(c: Case, resId?: string) {
  const forOther = (t: any) => resId && t.tags.some((g: string) => /rsv-|hold-/.test(g) && !g.includes(resId) && !/^told_outage|^code_told|^noise_warned/.test(g)) ||
    (resId && (t.rule || "").startsWith("pests.relocate") && !t.tags.includes(`relocate:${resId}`));
  const open = activeTasks(c)
    .filter((t) => t.status !== "blocked" && !forOther(t) && (t.rule !== "G1.compensation" || c.status === "fixed"))
    .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
  for (const t of open) {
    const m = GUEST_STEP.find(([re]) => re.test(t.rule || ""));
    if (m) return { text: m[1](t), due: t.due && t.due > world.now ? t.due : undefined };
  }
  return null;
}

function addTaskTo2(c: Case, title: string, team: any, assignee: string, kind: any) {
  return addTaskTo(c, { title, team, assignee, kind, due: world.now + 4 * 3600_000, rule: `${c.type}.${kind}` });
}

function infoBrief(res: any, u: Understanding, text: string): Brief {
  const ru = resolveUnit(res.unitResourceId)!;
  const say: string[] = [];
  const blocked = world.cases.find((c) => c.status !== "closed" && c.flags.includes("unit_blocked") && c.scope.reservationIds.includes(res.resourceId));
  if (blocked) {
    const t = tasksOf(blocked.id).find((x) => x.tags.some((tag) => tag === `relocate:${res.resourceId}`));
    return { handover: true, say: [`Thank you for your message. There is a problem with the flat we have to fix first, so we are preparing another flat for you. A colleague will write to you with all details${t?.due ? ` by ${hhmm(t.due)}` : " today"}.`] };
  }
  if (/luggage|bags|gepäck|bagagli/i.test(text)) {
    const kn = ru.cityName === "Wien" ? knowledgeText("Luggage storage Vienna") : null;
    const sameDayFree = !world.reservations.some((r: any) => r.unitResourceId === ru.id && r.departureDate === res.arrivalDate && r.resourceId !== res.resourceId);
    if (kn) say.push("None of our Vienna buildings have luggage storage. At the main station there are lockers (3.50 to 5 EUR per 24h) and a staffed luggage service (06:00 to 22:00). Near Naschmarkt, shops like Bounce take bags for 6 to 8 EUR.");
    else if (ru.propertyName === "Lindenhof") say.push("There is no luggage storage in the building. The nearest is the shop Bags & More on Kastanienallee (6 EUR per bag per day, open 9 to 20), or the lockers at Hauptbahnhof.");
    say.push(sameDayFree ? "If the flat is ready earlier, I will message you right away and you can bring your bags in." : "Another guest leaves that morning, so the flat is only ready after the cleaning.");
  } else if (/key|schlüssel|how do we get in|check-?in/i.test(text)) {
    say.push(`Check-in is self check-in from ${res.checkInTime || "15:00"}. Two days before arrival you get your check-in message with your personal codes and the steps.`);
    if (ru.propertyName === "Kanalblick" && res.arrivalDate >= "2026-12-01") say.push("Good to know: the building door code changes on 1 December, your check-in message will have the new one.");
    say.push(`The address is ${ru.address}, ${ru.location}.`);
  } else if (/sunday|sonntag|shop|supermarket|pharmacy|apotheke/i.test(text)) {
    say.push(ru.city?.operationalInfo?.notes?.split("\n")[0] || "Shops are mostly closed on Sundays.");
  } else if (/wifi|password/i.test(text) && ru.wifi) {
    say.push(`The wifi is ${ru.wifi.ssid}, password ${ru.wifi.password}. The router is ${ru.wifi.routerLocation?.toLowerCase()}.`);
  } else {
    return { handover: true, say: [`Thank you for your message. I have passed it to my colleagues with all details, they will answer you by ${hhmm(world.now + 2 * 3600_000)}.`] };
  }
  return { say, handover: false, resolvedByAI: true };
}

async function infoLLM(res: any, u: Understanding, text: string): Promise<Brief | null> {
  if (!llmStatus().enabled) return null;
  const ru = resolveUnit(res.unitResourceId)!;
  const facts = {
    flat: ru.name, address: ru.address, location: ru.location, checkIn: res.checkInTime, checkOut: res.checkOutTime,
    wifi: ru.wifi, houseRules: ru.houseRules, facilities: ru.facilities, parking: ru.parking?.instructions,
    equipment: ru.equipment.map((e: any) => `${e.name} (${e.status}) ${e.location || ""}`),
    knowledge: ru.knowledge.filter((k: any) => k.aiEligible).map((k: any) => `${k.latestRevision.title}: ${k.latestRevision.bodyMarkdown}`).map((s: string) => s.replace(/code\s*\d{4}/gi, "code [withheld]")),
    cityNotes: ru.city?.operationalInfo?.notes,
  };
  try {
    const out = await llmJSON<{ canAnswer: boolean; answerPoints: string[] }>(
      `You answer simple guest questions for Arbio using ONLY the facts given. If the facts do not contain the answer, set canAnswer=false. Never reveal door or key box codes. answerPoints are short English sentences with the facts the reply needs.`,
      `FACTS:\n${JSON.stringify(facts)}\n\nQUESTION:\n${text}`,
      { type: "object", properties: { canAnswer: { type: "boolean" }, answerPoints: { type: "array", items: { type: "string" } } }, required: ["canAnswer", "answerPoints"] },
      "fast",
    );
    if (!out.canAnswer || !out.answerPoints?.length) return null;
    return { say: out.answerPoints, handover: false, resolvedByAI: true };
  } catch {
    return null;
  }
}

export interface AgentResult {
  reply: string;
  caseId?: string;
  verify?: { purpose: string; to: string; demo: boolean };
  understanding: Understanding;
  photo?: PhotoAnalysis | null;
}

export async function handleGuestMessage(resId: string, text: string, opts: { at?: number; attachments?: string[]; photo?: { mime: string; data: string } } = {}): Promise<AgentResult> {
  const res = resById(resId);
  if (!res) throw new Error("Unknown reservation");
  const attachments = [...(opts.attachments || [])];
  let photo: PhotoAnalysis | null = null;
  let photoId: string | undefined;
  if (opts.photo) {
    photoId = savePhoto(resId, opts.photo.mime, opts.photo.data, opts.at ?? world.now);
    attachments.push(`photo:${photoId}`);
  }
  pushMessage(resId, text, { incoming: true, sentBy: null, at: opts.at, attachments });
  log({ kind: "guest_message", text: `${guestName(res)}: ${(text || "(photo)").slice(0, 120)}`, reservationId: resId, actor: guestName(res) });

  const open = openCasesFor(resId).filter((c) => c.primaryReservationId === resId || c.scope.reservationIds.includes(resId));
  // look at the photo first: what it shows is part of what the guest is telling us
  if (photoId) photo = await analysePhoto(getPhoto(photoId)!, text, res.listingName);
  const triageText = photo?.caption ? `${text}\n[Photo attached, it shows: ${photo.caption}]` : text;
  const u = await understand(triageText, res, historyText(resId, 10), open);
  if (photo && PHOTO_TO_CASE[photo.kind] && photo.kindP >= 0.6) {
    const fromPhoto = PHOTO_TO_CASE[photo.kind];
    const hasCase = open.some((x) => x.type === fromPhoto || (fromPhoto === "heating_unit" && x.type === "building_outage"));
    // the picture is clearer than a vague text ("look at this")
    if (!hasCase && ((u.confidence ?? 0) < 0.6 || ["info", "followup", "unclear"].includes(u.caseType))) {
      u.caseType = fromPhoto === "heating_unit" && /central heating of the building/i.test(resolveUnit(res.unitResourceId)?.technical?.heating || "") ? "building_outage" : fromPhoto;
      u.confidence = Math.max(u.confidence ?? 0, photo.kindP);
    }
    if (photo.healthRisk > 0.5 && !u.urgencySignals.includes("health")) u.urgencySignals.push("health");
  }
  if (u.language && text.length > 12) lastLang[resId] = u.language;
  u.language = lastLang[resId] || guestLanguage(resId);
  // safety first: hazard words beat every other playbook; a leak is an urgent repair, not mould
  const hazard = EMERGENCY_RX.test(text) && !u.confirmsFixed;
  if (hazard) u.caseType = "emergency";
  // the model may call a drip an emergency: without hazard words or a danger signal, take its next guess
  else if (u.caseType === "emergency" && (u.signals?.danger ?? 0) < 0.5) u.caseType = u.alternatives?.find((a) => a.type !== "emergency")?.type || "unclear";
  if (!hazard && (/\bleak(s|ing)?\b|\bdripping\b|\btropft\b|\bundicht\b|water (is )?(coming|leaking|running) (in|through|from|down)|wasserschaden|fuite d.eau|gotea/i.test(text) && ["mould", "unclear", "info", "building_outage"].includes(u.caseType))) u.caseType = "broken_item";
  track({ sim: world.now, kind: "triage", caseType: u.caseType, reservationId: resId, value: u.confidence ?? 0, text: `${u.source} ${u.caseType} urgency ${u.urgency ?? "-"} signals ${u.urgencySignals.join(",")}`, actor: u.source });

  let c: Case | undefined;
  let brief: Brief;
  const sameType = open.find((x) => x.type === u.caseType || (u.caseType === "heating_unit" && x.type === "building_outage"));
  // their own case first; a shared guest-facing case (e.g. one turnover, two families) counts too
  const mostRecentGuestCase =
    open.filter((x) => x.primaryReservationId === resId).sort((a, b) => b.updatedAt - a.updatedAt)[0] ||
    open.filter((x) => PB[x.type]?.open && !x.flags.includes("unit_blocked")).sort((a, b) => b.updatedAt - a.updatedAt)[0];

  // asking about money, a move or "any news" is about the problem they already have, not a new case
  const isPureInfo = /luggage|bags|gepäck|bagagli|how do we get the keys|sunday|sonntag|pharmacy|apotheke|supermarket/i.test(text);
  const recentlyClosed = world.cases.filter((x) => x.primaryReservationId === resId && x.status === "closed" && world.now - (x.closedAt || 0) < 3 * 86_400_000).sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0))[0];
  if (sameType && !(hazard && sameType.type !== "emergency")) {
    c = sameType;
    brief = followUp(c, res, u, text);
  } else if (!hazard && mostRecentGuestCase && (u.caseType === "followup" || u.caseType === "compensation" || (u.caseType === "info" && !isPureInfo))) {
    c = mostRecentGuestCase;
    brief = followUp(c, res, u, text);
  } else if (!mostRecentGuestCase && recentlyClosed?.compensation?.offeredEur && (u.caseType === "compensation" || u.asks.includes("refund"))) {
    c = recentlyClosed;
    timeline(c, { actor: "Guest", kind: "message", text: text.slice(0, 200) });
    brief = { handover: false, say: [`Of course. We already refunded ${c.compensation!.offeredEur} EUR for the time without ${c.type === "wifi" ? "internet" : "the service"}, you will see it on your booking within a few days. Sorry again for the trouble.`] };
  } else if (u.caseType === "followup") {
    brief = infoBrief(res, u, text);
  } else if (!hazard && u.source === "decision" && (u.confidence ?? 1) < UNSURE && !["info", "followup"].includes(u.caseType)) {
    // calibrated, not guessed: when the triage is unsure, a person decides (and sees the model's top guesses)
    const r = startCase("unclear", res, u, text);
    c = r.c;
    brief = r.brief;
  } else if (u.caseType !== "info" && PB[u.caseType]?.open) {
    // a related case owned by someone else (e.g. radar opened it) still gets the guest's message
    const r = startCase(u.caseType, res, u, text);
    c = r.c;
    brief = r.brief;
  } else {
    brief = (await infoLLM(res, u, text)) || infoBrief(res, u, text);
    if (!brief.handover) {
      log({ kind: "ai_reply", text: `Answered by AI alone: ${u.summary.slice(0, 80)}`, reservationId: resId, actor: "AI agent" });
      world.seq.msg += 0;
    }
  }

  // photos become evidence on the case, and can raise the priority on their own
  if (photo) {
    if (c) {
      c.facts.photos = [...(c.facts.photos || []), { ...photo, at: world.now }];
      timeline(c, {
        actor: "AI agent (Decision 1 + Gemini 4)", kind: "note",
        text: `Photo analysed: ${photo.kind.replace(/_/g, " ")} ${Math.round(photo.kindP * 100)}%, severity ${photo.severity.toFixed(1)}/3, health risk ${Math.round(photo.healthRisk * 100)}%. "${photo.caption}"`,
        why: "A photo is evidence: it is kept on the case and read by two models",
      });
      if (photo.severity >= 2.4 && photo.healthRisk > 0.5) escalate(c, "urgent", `Photo shows a severe problem with a health risk (${photo.severity.toFixed(1)}/3)`);
      if (c.type === "not_clean" && photo.matchesText > 0.6) addFlag(c, "photo_evidence");
    }
    if (photo.caption) brief.say.unshift(`Thank you for the photo. We can see it: ${photo.caption.replace(/\.$/, "")}.`);
  }

  // keep the triage on the case: the colleague sees why the AI did what it did, with numbers
  if (c && u.source === "decision") {
    c.facts.triage = { at: world.now, message: text.slice(0, 240), caseType: u.caseType, confidence: u.confidence, alternatives: u.alternatives, signals: u.signals, urgency: u.urgency, sentiment: u.sentiment, language: u.language, ms: u.ms };
    if ((u.urgency ?? 0) >= 2.6 && c.priority !== "urgent") escalate(c, bump(c.priority), `Gemini Decision 1 rates urgency ${u.urgency!.toFixed(1)} of 3`);
  }

  // the agent looks things up in the outside world when the playbook needs it (Tavily)
  if (c?.type === "broken_item" && !c.facts.laundromat && tavilyEnabled()) {
    try {
      const ru = resolveUnit(res.unitResourceId)!;
      const t = await tavilySearch(`Waschsalon laundromat open on Sunday near ${ru.address}`);
      const top = t.results?.[0];
      if (top) {
        c.facts.laundromat = `${top.title.replace(/\s*[-|–].*$/, "")} (${top.url})`;
        brief.say.push(`Nearest laundromat I found: ${c.facts.laundromat}.`);
        timeline(c, { actor: "AI agent", kind: "note", text: `Looked up a laundromat open on Sunday (Tavily): ${top.title}` });
      }
    } catch { /* lookup is a bonus, never block the reply */ }
  }

  const reply = await writeReply(res, u, brief, c);
  pushMessage(resId, reply, { incoming: false, sentBy: "Baton AI", automation: true });
  log({ kind: "ai_reply", text: `AI → ${guestName(res)}: ${reply.replace(/\s+/g, " ").slice(0, 120)}`, caseId: c?.id, reservationId: resId, actor: "AI agent" });
  if (c) {
    timeline(c, { actor: "AI agent", kind: "message", text: `Replied: ${reply.replace(/\s+/g, " ").slice(0, 220)}` });
    c.facts.lastToldGuest = c.guest?.message;
    c.facts.lastToldAt = world.now;
  }
  if (brief.resolvedByAI) aiResolved.push({ at: world.now, resId, caseId: c?.id, summary: u.summary });

  let verify: AgentResult["verify"];
  if (brief.verify && c) {
    const v = await startVerification(`guest:${resId}`, "guest", brief.verify.purpose);
    world.verifications[resId] = { ...world.verifications[resId], purpose: brief.verify.purpose, requestId: v.requestId, demoCode: v.demoCode, to: v.to, startedAt: world.now };
    c.facts.pendingReveal = brief.verify.reveal;
    verify = { purpose: brief.verify.purpose, to: v.to, demo: !!v.demoCode };
    timeline(c, { actor: "AI agent", kind: "note", text: `Identity check started (${v.demoCode ? "demo code" : "Vonage Verify SMS"} to ${v.to}) before sharing the key box code`, why: "Rule G10" });
  }
  changed();
  return { reply, caseId: c?.id, verify, understanding: u, photo };
}

/** After a successful 2FA, the agent sends what it was holding back. */
export async function releaseAfterVerification(resId: string) {
  const res = resById(resId);
  const c = openCasesFor(resId).find((x) => x.facts.pendingReveal);
  if (!c) return null;
  const reveal = c.facts.pendingReveal as string;
  delete c.facts.pendingReveal;
  c.facts.backupCodeSent = true;
  addFlag(c, "backup_code_sent");
  guestUpdate(c, 2, "Backup access sent. Tell us when you are inside.");
  const u = rulesUnderstand(reveal, res);
  u.language = guestLanguage(resId);
  const msg = await writeReply(res, u, { say: ["Thank you, you are verified.", reveal], handover: false }, c);
  pushMessage(resId, msg, { incoming: false, sentBy: "Baton AI", automation: true });
  timeline(c, { actor: "AI agent", kind: "message", text: "Identity verified (2FA). Backup key box code sent." , why: "Rule G10" });
  log({ kind: "ai_reply", text: `AI → ${guestName(res)}: backup access sent after 2FA`, caseId: c.id, reservationId: resId, actor: "AI agent" });
  changed();
  return msg;
}

export const aiResolved: { at: number; resId: string; caseId?: string; summary: string }[] = [];

/** Rule G11: a guest who is affected hears from us without having to ask. */
export async function proactiveUpdate(c: Case) {
  const res = resById(c.primaryReservationId);
  if (!res || c.flags.includes("unit_blocked")) return false; // guest has left the flat: nothing to update
  // only write when something changed, or after a long silence, and never right after another message
  const lastOut = (convByRes(res.resourceId)?.messages || []).filter((m: any) => !m.isIncoming).at(-1);
  if (lastOut && world.now - new Date(lastOut.date).getTime() < 25 * 60_000) return false;
  // only when there is news: a guest should know what is going on without hearing more than they need
  if (c.guest?.message === c.facts.lastToldGuest) return false;
  c.facts.lastToldGuest = c.guest?.message;
  c.facts.lastToldAt = world.now;
  const next = guestFacingNext(c, res.resourceId);
  const say = [`A quick update: ${(c.guest?.message || "we are still on it.").replace(/\s*Next update by \d\d:\d\d\.?/, "")}`];
  if (next) say.push(`Next: ${next.text}${next.due && !/\d\d:\d\d/.test(next.text) ? ` (by ${hhmm(next.due)})` : ""}.`);
  const u = rulesUnderstand("", res);
  u.language = guestLanguage(res.resourceId);
  u.summary = "(no new message, proactive update)";
  const msg = await writeReply(res, u, { say, handover: false }, c);
  pushMessage(res.resourceId, msg, { incoming: false, sentBy: "Baton AI", automation: true });
  timeline(c, { actor: "AI agent", kind: "guest_update", text: `Proactive update sent: ${say.join(" ").slice(0, 160)}`, why: "Rule G11: affected guests hear from us without asking" });
  c.facts.autoUpdates = (c.facts.autoUpdates || 0) + 1;
  return true;
}

export { startCase, followUp };
