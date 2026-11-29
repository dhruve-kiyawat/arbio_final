// The parts of "how Arbio works" that hold for every case: teams, when they work, how fast
// a case must move, money limits, and the rules nobody may break. Sources: HOW_WE_WORK.md,
// people.json availability, property notes. Assumptions we made are marked as such.
import type { Priority, TeamKey } from "../types.js";
import { localHour, weekday, isWeekend, at, ymd, addMin } from "../store.js";

export interface TeamDef {
  key: TeamKey;
  label: string;
  short: string;
  color: string; // accent used in the UI
  does: string;
  hours: (t: number) => { open: boolean; note: string };
}

const between = (t: number, from: number, to: number) => {
  const h = localHour(t);
  return h >= from && h < to;
};
const weekdayOnly = (t: number) => !isWeekend(t);

export const TEAMS: Record<TeamKey, TeamDef> = {
  ai_agent: {
    key: "ai_agent", label: "Baton AI agent", short: "AI", color: "#ddf299",
    does: "Answers guests 24/7 from unit data, knowledge and the playbook. Solves simple cases alone, hands over the rest with a full brief.",
    hours: () => ({ open: true, note: "Always on" }),
  },
  guest_comm: {
    key: "guest_comm", label: "Guest Communication", short: "GC", color: "#2e90fa",
    does: "Owns every guest-facing case. Talks to the guest, decides compensation within limits.",
    hours: (t) => between(t, 7, 23)
      ? { open: true, note: "Shift 07:00 to 23:00" }
      : { open: true, note: "Night phone only (Marek)" },
  },
  pm: {
    key: "pm", label: "Property Management", short: "PM", color: "#f79009",
    does: "Local team on the ground: owners, technicians, cleaning partners, visits.",
    hours: (t) => weekdayOnly(t) && between(t, 8, 18)
      ? { open: true, note: "Mon to Fri 08:00 to 18:00" }
      : { open: true, note: "On call for emergencies only" },
  },
  cleaning: {
    key: "cleaning", label: "Cleaning partner", short: "CL", color: "#12b76a",
    does: "Departure cleanings, extra cleanings, bringing items, checking keys.",
    hours: (t) => between(t, 9, 18) ? { open: true, note: "Every day ~09:00 to 18:00" } : { open: false, note: "Back at 09:00" },
  },
  technician: {
    key: "technician", label: "Technician", short: "TE", color: "#9e77ed",
    does: "External companies. Do the work, report back. Never promise guests dates or money.",
    hours: (t) => weekdayOnly(t) && between(t, 7, 16)
      ? { open: true, note: "Weekdays" }
      : { open: false, note: "Weekend: emergency service with surcharge only" },
  },
  guest_experience: {
    key: "guest_experience", label: "Guest Experience", short: "GX", color: "#ee46bc",
    does: "Compensation above GC limits, refunds, reviews, escalated guests.",
    hours: (t) => weekdayOnly(t) && between(t, 9, 18) ? { open: true, note: "Mon to Fri 09:00 to 18:00" } : { open: false, note: "Back Monday 09:00" },
  },
  central_ops: {
    key: "central_ops", label: "Central Ops", short: "CO", color: "#06aed4",
    does: "Calendar, availability, relocations, listings on Airbnb, Booking.com, Expedia.",
    hours: (t) => weekday(t) !== "Sunday" && between(t, 8, 20) ? { open: true, note: "Mon to Sat 08:00 to 20:00" } : { open: false, note: "Back Monday 08:00" },
  },
  finops: {
    key: "finops", label: "FinOps", short: "FI", color: "#667085",
    does: "Payments, deposits, payouts, invoices.",
    hours: (t) => weekdayOnly(t) && between(t, 9, 17) ? { open: true, note: "Mon to Fri 09:00 to 17:00" } : { open: false, note: "Back Monday 09:00" },
  },
  owner: {
    key: "owner", label: "Owner", short: "OW", color: "#b54708",
    does: "Owns the flat. Talks only to Property Management. Consent in writing for repairs over budget.",
    hours: () => ({ open: true, note: "Via Property Management only" }),
  },
  building_mgmt: {
    key: "building_mgmt", label: "Building management", short: "HV", color: "#475467",
    does: "Runs common parts: central heating, house door, garage. Not Arbio, not the owner.",
    hours: (t) => weekdayOnly(t) ? { open: true, note: "Weekdays" } : { open: false, note: "Weekend: emergency line only" },
  },
  guest: {
    key: "guest", label: "Guest", short: "GU", color: "#121212",
    does: "We are waiting for the guest to answer or confirm.",
    hours: () => ({ open: true, note: "" }),
  },
};

/** How fast (HOW_WE_WORK: urgent at once, high 2h, medium same working day, low 24h). */
export function slaDue(p: Priority, from: number): number {
  if (p === "urgent") return addMin(from, 15);
  if (p === "high") return addMin(from, 120);
  if (p === "low") return addMin(from, 24 * 60);
  // medium: end of the same working day (18:00), or +4h if already late
  const eod = at(ymd(from), "18:00");
  return eod - from > 60 * 60_000 ? eod : addMin(from, 240);
}

export const PRIORITY_ORDER: Priority[] = ["urgent", "high", "medium", "low"];
export const bump = (p: Priority): Priority => PRIORITY_ORDER[Math.max(0, PRIORITY_ORDER.indexOf(p) - 1)];

/**
 * Compensation limits. HOW_WE_WORK leaves money out on purpose, so these are OUR assumptions,
 * written down so a mentor can change them in one place.
 */
export const COMPENSATION = {
  gcMaxPctOfStay: 15, // Guest Communication may offer up to 15% of the stay ...
  gcMaxEur: 120, // ... and never more than 120 EUR without approval
  gxMaxEur: 600, // Guest Experience approves up to 600 EUR, above: senior + Finance
  severity: {
    // share of the nightly rate per affected night
    minor: 0.15, // e.g. wifi down for a few hours
    moderate: 0.3, // e.g. no washing machine, missing towels, not clean
    major: 0.5, // e.g. no hot water / heating for a night
    unusable: 1.0, // flat could not be used (pests, no access, moved out)
  } as Record<string, number>,
};

export function suggestCompensation(res: any, nightsAffected: number, severity: keyof typeof COMPENSATION.severity, extraEur = 0) {
  const rate = res?.pricing?.nightlyRate || (res?.totalPrice || 0) / Math.max(1, nightsOf(res));
  const raw = Math.round(rate * nightsAffected * (COMPENSATION.severity[severity] ?? 0.3) + extraEur);
  const total = res?.totalPrice || 0;
  const pct = total ? Math.round((raw / total) * 100) : 0;
  const approver = raw <= COMPENSATION.gcMaxEur && pct <= COMPENSATION.gcMaxPctOfStay
    ? "guest_comm"
    : raw <= COMPENSATION.gxMaxEur ? "guest_experience" : "senior_finance";
  return { eur: raw, pct, approver, rate: Math.round(rate) };
}

export function nightsOf(res: any) {
  if (!res) return 1;
  return Math.max(1, Math.round((at(res.departureDate) - at(res.arrivalDate)) / 86_400_000));
}

/** Rules that hold for most cases. Shown in the playbook, given to the AI as guardrails. */
export const GLOBAL_RULES = [
  { id: "G1", text: "Fix first, compensate second. Try to solve it before handing over.", src: "HOW_WE_WORK" },
  { id: "G2", text: "Hand over to a team, not a person. Guest Communication stays responsible for the guest.", src: "HOW_WE_WORK" },
  { id: "G3", text: "Urgent: at once. High: within 2 hours. Medium: same working day. Low: within 24 hours.", src: "HOW_WE_WORK" },
  { id: "G4", text: "A case is done only when the fix is confirmed AND the guest was told. A refund alone does not close a case.", src: "HOW_WE_WORK" },
  { id: "G5", text: "A threat of a bad review does not change the compensation amount.", src: "HOW_WE_WORK" },
  { id: "G6", text: "Owners talk only to Property Management. Repairs above budget need the owner's written consent.", src: "HOW_WE_WORK" },
  { id: "G7", text: "Never ask a guest to wait without telling them until when.", src: "HOW_WE_WORK §9" },
  { id: "G8", text: "Danger first: if anyone is in danger (child locked in, medical need, gas, fire) the guest calls 112 first.", src: "HOW_WE_WORK §6, §11" },
  { id: "G9", text: "Technicians never promise guests dates or money. Only Guest Communication does, after PM confirmed.", src: "HOW_WE_WORK §7" },
  { id: "G10", text: "Door and key box codes are only given after the guest's identity is verified (2FA to the phone on the booking).", src: "Baton addition" },
  { id: "G11", text: "Every open guest case gets an update at least every 30 minutes while the guest is affected.", src: "HOW_WE_WORK §11, extended" },
  { id: "G12", text: "When sources disagree (unit notes, knowledge, emails), say so, use the newest, and open a task to fix the stale one.", src: "Baton addition" },
  { id: "G13", text: "When a unit has an open problem, check the next arriving guest before the problem reaches them.", src: "Baton addition" },
];
