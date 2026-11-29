// Guests send photos (mould, bites, a boiler error, a messy flat). Two Gemini models look at each one:
// Gemini Decision 1 answers calibrated questions about it (what, how bad, health risk, does it match
// the text) and Gemini 4 writes a one-line factual caption for the team. Both feed the triage.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decide, yesNo, llmVision, llmStatus } from "./llm.js";

export interface Photo { id: string; resId: string; mime: string; data: string; at: number }
export interface PhotoAnalysis {
  id: string;
  kind: string;
  kindP: number;
  alternatives: { kind: string; p: number }[];
  severity: number; // 0..3
  healthRisk: number;
  matchesText: number;
  caption: string;
  ms: number;
}

const photos = new Map<string, Photo>();
export const resetPhotos = () => photos.clear();
export const getPhoto = (id: string) => photos.get(id);

export const ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp"];

export function savePhoto(resId: string, mime: string, data: string, at: number) {
  const id = crypto.randomBytes(8).toString("hex");
  photos.set(id, { id, resId, mime, data, at });
  return id;
}

/** What a photo shows → the playbook it points to. */
export const PHOTO_TO_CASE: Record<string, string> = {
  mould: "mould",
  insects_or_bites: "pests",
  dirt_or_trash: "not_clean",
  unmade_or_missing_linen: "not_clean",
  error_display: "heating_unit",
  lock_or_keypad: "access",
  water_leak: "broken_item",
  broken_item: "broken_item",
};

const KINDS: Record<string, string> = {
  mould: "mould, damp or black spots on walls or ceiling",
  insects_or_bites: "insects (bed bugs, cockroaches) or bites on skin",
  dirt_or_trash: "dirt, stains or trash left behind",
  unmade_or_missing_linen: "unmade beds, used linen or missing towels",
  error_display: "a device display showing an error code (boiler, router)",
  lock_or_keypad: "a door lock, keypad or key box",
  water_leak: "water leaking or water damage",
  broken_item: "a broken appliance or furniture",
  other: "something else or nothing problematic",
};

export async function analysePhoto(p: Photo, guestText: string, flatName: string): Promise<PhotoAnalysis | null> {
  if (!llmStatus().enabled) return null;
  const started = Date.now();
  const input = [
    { type: "text", text: `Photo sent by a guest of the furnished flat "${flatName}". The guest wrote: "${guestText || "(no text)"}"` },
    { type: "image", data: p.data, mime_type: p.mime },
  ];
  const [d, caption] = await Promise.all([
    decide(input, {
      kind: { type: "choice", instructions: "What does the photo mainly show?", criteria: KINDS },
      severity: { type: "score", instructions: "How severe is the problem visible in the photo for a guest staying in the flat?", criteria: ["nothing visible", "minor", "moderate", "severe"] },
      health_risk: yesNo("Could what is shown be a health risk for the guests (especially children)?"),
      matches_text: yesNo("Does the photo match what the guest describes?"),
    }, 12000).catch(() => null),
    llmVision(
      "You describe guest photos for an apartment operations team. One factual sentence, max 25 words: what is visible, where, how much, and any readable codes or text. No speculation about cause, no advice.",
      `Guest message: "${guestText || "(no text)"}". Describe the photo.`,
      { mime: p.mime, data: p.data },
    ).catch(() => ""),
  ]);
  if (!d && !caption) return null;
  const kindA = d?.kind;
  return {
    id: p.id,
    kind: kindA?.choice || "other",
    kindP: kindA?.confidence ?? 0,
    alternatives: Object.entries(kindA?.probabilities || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind, pr]) => ({ kind, p: pr })),
    severity: d?.severity?.score ?? 0,
    healthRisk: d?.health_risk?.noul ?? 0,
    matchesText: d?.matches_text?.noul ?? 0,
    caption: caption.replace(/\s+/g, " ").trim(),
    ms: Date.now() - started,
  };
}

/** For the replay: the situations describe photos in words; use our demo photos for them. */
export function demoPhotoFor(description: string): { mime: string; data: string } | null {
  const file = /insect|bug/i.test(description) ? "bedbugs.jpg" : /mould|mold/i.test(description) ? "mould.jpg" : /F\.?28|boiler/i.test(description) ? "boiler.jpg" : /trash|bed/i.test(description) ? "messy.jpg" : null;
  if (!file) return null;
  const f = path.resolve(process.cwd(), "web", "public", "demo", file);
  if (!fs.existsSync(f)) return null;
  return { mime: "image/jpeg", data: fs.readFileSync(f).toString("base64") };
}
