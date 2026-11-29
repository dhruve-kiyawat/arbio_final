// Fact extraction with provenance. The same fact lives in several places (unit notes,
// knowledge entries, emails) and they do not always agree. We read all of them, keep the
// source and date of each value, and report when they disagree.
import type { Conflict } from "./types.js";
import { world, resolveUnit, unitById } from "./store.js";

export interface SourcedValue { value: string; source: string; date?: string; ref?: string }

const knDate = (k: any) => k.latestRevision?.createdAt;

export function keyboxCodes(unitId: string): SourcedValue[] {
  const ru = resolveUnit(unitId);
  if (!ru) return [];
  const out: SourcedValue[] = [];
  const unitNotes: string = ru.unit.operationalInfo?.notes || "";
  const m = unitNotes.match(/key ?box[^\n]*?code\s*(\d{4})/i);
  if (m) out.push({ value: m[1], source: "Unit notes", date: ru.unit.updatedAt, ref: ru.id });
  for (const k of ru.knowledge) {
    const body: string = k.latestRevision?.bodyMarkdown || "";
    const km = body.match(/key ?box[^\n]*?code\s*(\d{4})/i);
    if (km) out.push({ value: km[1], source: `Knowledge: ${k.latestRevision.title}`, date: knDate(k), ref: k.resourceId });
  }
  return out;
}

export function wifiFacts(unitId: string): SourcedValue[] {
  const ru = resolveUnit(unitId);
  if (!ru) return [];
  const out: SourcedValue[] = [];
  if (ru.wifi?.ssid) out.push({ value: `${ru.wifi.ssid} / ${ru.wifi.password}${ru.wifi.instructions ? ` (${ru.wifi.instructions})` : ""}`, source: "Unit profile (wifi)", date: ru.unit.updatedAt, ref: ru.id });
  for (const k of ru.knowledge) {
    const body: string = k.latestRevision?.bodyMarkdown || "";
    const s = body.match(/WLAN:\s*\**([^*\n]+)\**/i);
    const p = body.match(/Passwort:\s*\**([^*\n]+)\**/i);
    const router = body.match(/Router:\s*([^\n]+)/i);
    if (s) out.push({ value: `${s[1].trim()} / ${p?.[1]?.trim() ?? "?"}${router ? ` (router: ${router[1].trim()})` : ""}`, source: `Knowledge: ${k.latestRevision.title}`, date: knDate(k), ref: k.resourceId });
  }
  return out;
}

const newest = (vals: SourcedValue[]) => [...vals].sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];

export function unitConflicts(unitId: string): Conflict[] {
  const out: Conflict[] = [];
  const codes = keyboxCodes(unitId);
  if (new Set(codes.map((c) => c.value)).size > 1) {
    const n = newest(codes);
    out.push({
      fact: "Backup key box code",
      values: codes,
      advice: `Sources disagree. Newest source says ${n.value} (${n.source}). Have someone on site confirm the code before a guest needs it, then fix the stale entry.`,
    });
  }
  const wifi = wifiFacts(unitId);
  const ssids = new Set(wifi.map((w) => w.value.split(" / ")[0].trim()));
  if (ssids.size > 1) {
    const n = newest(wifi);
    out.push({
      fact: "Wifi network and router",
      values: wifi,
      advice: `Knowledge entry is older than the unit profile. Use ${n.value.split(" (")[0]} and update the knowledge entry, the automatic replies read it.`,
    });
  }
  return out;
}

export function allConflicts() {
  return world.units.flatMap((u: any) => unitConflicts(u.resourceId).map((c) => ({ unitId: u.resourceId, unitName: unitById(u.resourceId)?.profile?.name, ...c })));
}

export function bestKeyboxCode(unitId: string) {
  const codes = keyboxCodes(unitId);
  return codes.length ? newest(codes) : undefined;
}

/** Text of a knowledge entry by (partial) title, for grounding. */
export function knowledgeText(titlePart: string) {
  const k = world.knowledge.find((x: any) => (x.latestRevision?.title || "").toLowerCase().includes(titlePart.toLowerCase()));
  return k?.latestRevision?.bodyMarkdown as string | undefined;
}

export function contactOf(name: string) {
  const p = world.people.find((x: any) => x.name === name);
  const phone = p?.contacts?.find((c: any) => c.type === "phone")?.value;
  const email = p?.contacts?.find((c: any) => c.type === "email")?.value;
  return phone || email || "";
}
