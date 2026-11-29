// Layer 2: the copilot for the person who takes over. Brief, facts with sources, conflicts,
// the playbook checklist, a drafted reply in the guest's language, tips in the moment, and
// live suggestions while a call or chat is still going.
import type { Case } from "./types.js";
import { world, resById, resolveUnit, guestName, hhmm, dayLabel, tasksOf, convByRes, lockById, onCallPm, nextArrivalAfter, arrivalMs, departureMs, isWeekend } from "./store.js";
import { PB, type Brief } from "./playbook/playbooks.js";
import { TEAMS, GLOBAL_RULES, COMPENSATION } from "./playbook/ontology.js";
import { llmText, llmJSON, llmStatus, type Tier } from "./llm.js";
import { historyText, guestLanguage, LANG_NAME, FORMAL } from "./agent.js";
import { tavilyEnabled } from "./integrations/tavily.js";

export function copilotFor(c: Case) {
  const pb = PB[c.type];
  const res = resById(c.primaryReservationId);
  const ru = resolveUnit(c.scope.unitIds[0]);
  const facts: { label: string; value: string; source: string }[] = [];
  if (res) {
    facts.push({ label: "Guest", value: `${guestName(res)} · ${res.guest.composition?.numberOfGuests} guests${res.guest.composition?.children || res.guest.composition?.infants ? ` (${res.guest.composition.children} children, ${res.guest.composition.infants} infants)` : ""} · speaks ${res.guest.preferredLanguage?.toUpperCase()}`, source: "reservation" });
    facts.push({ label: "Stay", value: `${res.arrivalDate} → ${res.departureDate} · ${res.channelName} · ${res.paymentState}`, source: "reservation" });
    if (res.operationalData?.guestNotes) facts.push({ label: "Guest notes", value: res.operationalData.guestNotes, source: "reservation" });
    if (res.operationalData?.invoiceTo) facts.push({ label: "Invoice to", value: res.operationalData.invoiceTo, source: "reservation" });
  }
  if (ru) {
    facts.push({ label: "Flat", value: `${ru.name} · ${ru.location} · ${ru.address}`, source: "unit + property" });
    if (["heating_unit", "building_outage"].includes(c.type)) facts.push({ label: "Heating", value: `${ru.technical?.heating} · ${ru.technical?.boiler}`, source: "unit" });
    if (c.type === "wifi" && ru.wifi) facts.push({ label: "Wifi (unit profile)", value: `${ru.wifi.ssid} / ${ru.wifi.password} · ${ru.wifi.instructions || ""}`, source: "unit" });
    const step = ru.checkInSteps.find((s: any) => s.lock?.smartLockResourceId && s.lock.provider === "vendor_b");
    const lock = step && lockById(step.lock.smartLockResourceId);
    if (lock && ["access", "lock_battery"].includes(c.type)) facts.push({ label: "Door lock", value: `${lock.name} · battery ${lock.batteryLevel}% · ${lock.status}`, source: "smart_locks" });
    for (const n of ru.notes) if (n.layer !== "city") facts.push({ label: `${n.layer} notes`, value: String(n.text).slice(0, 260), source: n.layer });
    const next = nextArrivalAfter(ru.id, res ? departureMs(res) - 3600_000 : world.now, res?.resourceId);
    if (next) facts.push({ label: "Next arrival", value: `${guestName(next)} · ${dayLabel(arrivalMs(next))} · ${next.guest?.composition?.numberOfGuests} guests`, source: "calendar" });
  }
  const pm = ru ? onCallPm(ru.unit) : undefined;
  const availability = (["guest_comm", "pm", "cleaning", "technician", "guest_experience", "central_ops", "finops"] as const).map((k) => ({ team: k, label: TEAMS[k].label, ...TEAMS[k].hours(world.now), who: k === "pm" ? pm : undefined }));
  const rules = GLOBAL_RULES.filter((r) =>
    r.id === "G7" || r.id === "G4" ||
    (r.id === "G5" && (c.flags.includes("review_risk") || c.type === "compensation")) ||
    (r.id === "G6" && tasksOf(c.id).some((t) => t.tags.some((g) => g.startsWith("owner_contacted")))) ||
    (r.id === "G10" && c.type === "access") || (r.id === "G8" && ["access", "building_outage", "heating_unit"].includes(c.type)) ||
    (r.id === "G13" && !!c.facts.nextGuest) || (r.id === "G12" && c.conflicts.length > 0) || (r.id === "G9" && tasksOf(c.id).some((t) => t.team === "technician")));
  const drafts = c.facts.drafts || {};
  return {
    playbook: pb ? { key: pb.key, name: pb.name, steps: pb.steps, neverDo: pb.neverDo, tips: pb.tips, escalation: pb.escalation, closeWhen: pb.closeWhen, sources: pb.sources } : null,
    facts,
    conflicts: c.conflicts,
    rules,
    availability,
    lookups: pb?.lookups ? pb.lookups({ c, res, ru: ru || undefined }) : [],
    lookupLive: tavilyEnabled(),
    draftBriefs: drafts,
    compensation: c.compensation ? { ...c.compensation, limits: COMPENSATION } : null,
    triage: c.facts.triage || null,
    photos: c.facts.photos || [],
    weekend: isWeekend(world.now),
  };
}

function briefFallback(c: Case) {
  const open = tasksOf(c.id).filter((t) => !["done", "cancelled"].includes(t.status));
  const done = tasksOf(c.id).filter((t) => t.status === "done");
  return [
    `What happened: ${c.summary}`,
    done.length ? `Done: ${done.map((t) => t.title).slice(0, 3).join("; ")}` : "Nothing done yet.",
    `Next: ${c.baton.reason} (${TEAMS[c.baton.team].label}${c.baton.person ? `, ${c.baton.person}` : ""}${c.baton.due ? `, by ${hhmm(c.baton.due)}` : ""}).`,
    open.length > 1 ? `Also open: ${open.slice(1, 4).map((t) => t.title).join("; ")}` : "",
  ].filter(Boolean).join("\n");
}

export async function caseBrief(c: Case): Promise<{ text: string; source: string }> {
  if (!llmStatus().enabled) return { text: briefFallback(c), source: "rules" };
  try {
    const text = await llmText(
      "You brief a colleague from Arbio Guest Communication who takes over a case. 4 short lines: 1) what happened (with times), 2) what was tried/done, 3) what the guest wants and their mood, 4) the single most important next move and the main risk. Plain text, no markdown, no greeting. Use only the facts given.",
      `CASE ${c.id}: ${c.title}\nSummary: ${c.summary}\nFlags: ${c.flags.join(", ")}\nTimeline:\n${c.timeline.slice(-15).map((t) => `${hhmm(t.at)} ${t.actor}: ${t.text}`).join("\n")}\nOpen tasks:\n${tasksOf(c.id).filter((t) => !["done", "cancelled"].includes(t.status)).map((t) => `- ${t.title} [${TEAMS[t.team].label}${t.assignee ? `, ${t.assignee}` : ""}, ${t.status}]`).join("\n")}\nConversation:\n${c.primaryReservationId ? historyText(c.primaryReservationId, 10) : "(no guest chat)"}`,
      0.2,
      "fast", // shown the moment a case opens: speed over depth
    );
    return { text, source: "gemini" };
  } catch {
    return { text: briefFallback(c), source: "rules" };
  }
}

export async function draftReply(c: Case, resId: string, instruction?: string, tier: Tier = "fast"): Promise<{ text: string; translation?: string; source: string }> {
  const res = resById(resId);
  const brief: Brief | undefined = c.facts.drafts?.[resId];
  const lang = guestLanguage(resId);
  const statusLine = `Current state: ${c.guest?.message || ""}. Next: ${c.baton.reason}${c.baton.due ? ` by ${hhmm(c.baton.due)}` : ""}.`;
  const fallback = () => {
    const say = brief?.say?.length ? brief.say : [statusLine];
    return `Hi ${res?.guest?.firstName || ""},\n\n${say.join(" ")}\n\nLena, Arbio`;
  };
  if (!llmStatus().enabled) return { text: fallback(), source: "rules" };
  const pb = PB[c.type];
  try {
    const out = await llmJSON<{ reply: string; english: string }>(
      `You draft a reply for an Arbio Guest Communication colleague (Lena) to send to a guest. Write the whole reply in ${LANG_NAME[lang] || "the language of the guest's last message"}. ${FORMAL[lang] || ""} Warm, concrete, short (3-6 sentences), no emojis, flawless spelling, sign as "Lena, Arbio".
Use the PLAYBOOK BRIEF and the case state as the only source of promises. Never promise times, money or visits that are not in them.
Never do: ${pb?.neverDo.join("; ") || "-"}. Global rules: never ask to wait without saying until when; review threats do not change compensation.
Also return "english": an English translation of the reply for the colleague.`,
      `Guest: ${guestName(res)}\nConversation:\n${historyText(resId, 12)}\n\nPLAYBOOK BRIEF:\n- ${(brief?.say || []).join("\n- ") || "(none)"}\nCase state: ${statusLine}\nOpen tasks: ${tasksOf(c.id).filter((t) => !["done", "cancelled"].includes(t.status)).map((t) => `${t.title} (${t.status}${t.due ? `, due ${hhmm(t.due)}` : ""})`).join("; ")}\n${instruction ? `Colleague's instruction: ${instruction}` : ""}`,
      { type: "object", properties: { reply: { type: "string" }, english: { type: "string" } }, required: ["reply", "english"] },
      tier,
    );
    return { text: out.reply, translation: lang !== "en" ? out.english : undefined, source: "gemini" };
  } catch {
    return { text: fallback(), source: "rules" };
  }
}

/** Live assist: called with the newest part of a call transcript or chat while it is going. */
export async function liveAssist(c: Case, transcript: string) {
  const pb = PB[c.type];
  const rules: { say: string[]; lookups: string[]; warnings: string[] } = { say: [], lookups: [], warnings: [] };
  const t = transcript.toLowerCase();
  if (/hotel|move|another (flat|apartment)/.test(t)) { rules.say.push("Do not promise a hotel yet: say the manager on duty decides within the hour, and when you will call back."); rules.warnings.push("Hold a replacement BEFORE offering it (HOW_WE_WORK §10.4)."); }
  if (/money|refund|compensation|review/.test(t)) rules.warnings.push("Compensation only after the fix, within limits. A review threat does not change the amount.");
  if (/code|key ?box|door/.test(t)) rules.warnings.push("Verify identity (SMS code) before reading out any code.");
  if (/child|baby|son|daughter|asthma|sick|fever/.test(t)) rules.warnings.push("Child or health mentioned → urgent. Ask: is anyone in danger right now?");
  if (/pharmacy|apotheke|doctor/.test(t)) rules.lookups.push("Notdienst Apotheke near " + (resolveUnit(c.scope.unitIds[0])?.address || ""));
  if (!llmStatus().enabled) return { ...rules, source: "rules" };
  try {
    const out = await llmJSON<{ say: string[]; lookups: string[]; warnings: string[] }>(
      `You are a live copilot for an Arbio Guest Communication colleague on a call with a guest. From the newest transcript, suggest: "say" (max 2 short sentences they could say next), "lookups" (max 2 web searches that would help right now), "warnings" (max 2 playbook guardrails relevant right now). Playbook: ${pb?.name}. Never do: ${pb?.neverDo.join("; ")}. Tips: ${pb?.tips.join(" ")}`,
      `Case: ${c.title}. Status: ${c.guest?.message}. Next: ${c.baton.reason}.\nTranscript (newest last):\n${transcript.slice(-1500)}`,
      { type: "object", properties: { say: { type: "array", items: { type: "string" } }, lookups: { type: "array", items: { type: "string" } }, warnings: { type: "array", items: { type: "string" } } }, required: ["say", "lookups", "warnings"] },
      "fast", // live while the guest is on the phone
    );
    return { say: out.say.slice(0, 2), lookups: [...new Set([...out.lookups, ...rules.lookups])].slice(0, 3), warnings: [...new Set([...rules.warnings, ...out.warnings])].slice(0, 3), source: "gemini" };
  } catch {
    return { ...rules, source: "rules" };
  }
}
