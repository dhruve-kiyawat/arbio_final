// General playbooks: the same playbook, without a known history.
//
// The detailed playbooks know each scripted flat (its boiler, its owner, its last complaint).
// A guest outside those situations must not inherit someone else's story, so for them we run
// the general version: the right team, priority and due time, and a reply that only says
// what is true for this guest.
import type { Task, TeamKey } from "../types.js";
import { world, hhmm, dayLabel, ymd, addMin, onCallPm, cleaningPartnerFor, guestName } from "../store.js";
import { addTaskTo, escalate, guestUpdate, timeline } from "../engine.js";
import { TEAMS } from "./ontology.js";
import type { Brief, Ctx } from "./playbooks.js";

/**
 * Which guest + playbook pairs the scripted situations are about (measured by replaying the
 * whole day). Only these keep the detailed playbook; every other guest and every other request
 * gets the general version.
 */
const SCRIPTED: Record<string, string[]> = {
  heating_unit: ["rsv-3eeb36b503f1", "rsv-ab1caa1e96cf"],
  building_outage: ["rsv-198d6c3f0eda", "rsv-03585cf0370c"],
  mould: ["rsv-02979f46a940", "rsv-a807152275eb"],
  not_clean: ["rsv-7d4f21c4d58c"],
  turnover: ["rsv-640448e63676", "rsv-20f03ee86992", "rsv-a461f8854adb"],
  smoke_detector: ["rsv-20f03ee86992", "rsv-a461f8854adb"],
  extension: ["rsv-42e3c5922f83"],
  wifi: ["rsv-c3c3c18f9dec"],
  noise: ["rsv-7cb7747f20b4"],
  pests: ["rsv-3a2725a885d0", "rsv-410313382ee9", "rsv-640448e63676"],
  pets: ["rsv-972e641d2606"],
  item_request: ["rsv-0a334b7e3d49"],
};

const when = (ms: number) => (ymd(ms) === ymd(world.now) ? `today at ${hhmm(ms)}` : `${dayLabel(ms)} at ${hhmm(ms)}`);
const LOST = /\b(left|forgot|forgotten|lost)\b|vergessen|verloren|liegen lassen|oubli|perdu|olvid|perdi|dimenticat/i;

type General = {
  team: TeamKey;
  kind: Task["kind"];
  minutes: number;
  task: (x: { ru: any; name: string; text: string }) => string;
  say: (x: { ru: any; by: string; kids: boolean; health: boolean; text: string }) => string[];
  step: string; // what the guest's tracker shows
};

const GENERAL: Record<string, General> = {
  heating_unit: {
    team: "pm", kind: "repair", minutes: 60, step: "Technician being arranged",
    task: ({ ru, name }) => `No heating or hot water in ${ru?.name}: call ${name}, then send the technician`,
    say: ({ by, kids }) => [
      "I am sorry you have no heating or hot water, that is not okay.",
      "Our property team is arranging a technician now.",
      kids ? "If the flat gets cold tonight, we will bring extra heaters for your child." : "",
      `I will confirm the time with you ${by}.`,
    ],
  },
  building_outage: {
    team: "pm", kind: "call", minutes: 60, step: "Checking with the building",
    task: ({ ru }) => `Heating or hot water out in ${ru?.name}: check if the whole building is affected, call the building management`,
    say: ({ by }) => [
      "I am sorry about this.",
      "We are checking whether it is only your flat or the whole building, and calling the building management.",
      `I will update you ${by}.`,
    ],
  },
  mould: {
    team: "pm", kind: "check", minutes: 24 * 60, step: "Inspection being planned",
    task: ({ ru }) => `Damp or mould reported in ${ru?.name}: inspect, inform the owner, decide treatment`,
    say: ({ by, health, kids }) => [
      "Thank you for telling us, and I am sorry. You did nothing wrong.",
      "Could you send one or two photos? It helps our team judge it.",
      health || kids ? "If anyone has trouble breathing, please call the doctor on call (116117) or 112 in an emergency, and tell us if you would like to move." : "",
      `Our property team will look at it and get back to you ${by}.`,
    ],
  },
  not_clean: {
    team: "cleaning", kind: "clean", minutes: 120, step: "Cleaning partner informed",
    task: ({ ru }) => `Guest reports ${ru?.name} was not clean: quick clean or move`,
    say: ({ by }) => [
      "I am sorry the flat was not clean, that should not happen.",
      "Could you send a photo? I have asked our cleaning partner to come back.",
      `I will tell you the time ${by}.`,
    ],
  },
  turnover: {
    team: "cleaning", kind: "decide", minutes: 120, step: "Asking the cleaning team",
    task: ({ ru, text }) => `Check-in / check-out time request for ${ru?.name}: "${text.slice(0, 80)}". Ask the cleaning partner before promising`,
    say: ({ by }) => [
      "Thanks for asking! The flat may have another guest the same day, so I first check with our cleaning team.",
      `You will have an answer ${by}, also if it is a no.`,
    ],
  },
  smoke_detector: {
    team: "pm", kind: "repair", minutes: 240, step: "Replacement planned",
    task: ({ ru }) => `Smoke detector in ${ru?.name} beeping: replace it`,
    say: ({ by }) => [
      "Sorry about the noise. If it beeps every few seconds, the battery is low: you may twist the detector off its mount, but please do not remove the battery.",
      `Our property team will replace it, and I will confirm a time ${by}.`,
    ],
  },
  extension: {
    team: "central_ops", kind: "decide", minutes: 120, step: "Checking availability",
    task: ({ ru, text }) => `Guest asks to stay longer in ${ru?.name}: "${text.slice(0, 80)}". Check the calendar, send an offer`,
    say: ({ by }) => [
      "Thanks for asking! I am checking whether your flat is free for the extra time.",
      `You will get an answer with the price ${by}.`,
    ],
  },
  wifi: {
    team: "pm", kind: "repair", minutes: 240, step: "Line being checked",
    task: ({ ru }) => `Internet not working in ${ru?.name}: check the line and the router`,
    say: ({ ru, by }) => [
      "Sorry about the internet.",
      ru?.wifi?.ssid ? `Your network is ${ru.wifi.ssid}${ru.wifi.password ? `, password ${ru.wifi.password}` : ""}.` : "",
      "Please restart the router once: unplug it for 30 seconds, then wait 3 minutes.",
      `If it still does not work, our team checks the line and I will update you ${by}.`,
    ],
  },
  noise: {
    team: "guest_comm", kind: "notify", minutes: 60, step: "Building management contacted",
    task: ({ ru, name }) => `${name} is disturbed by noise in or near ${ru?.name}: contact the building management, check if it is one of our flats`,
    say: ({ by }) => [
      "I am sorry you could not sleep, thank you for telling us.",
      "We are contacting the building management about the noise.",
      "If it happens again after 22:00, message us straight away and we act at once.",
      `I will update you ${by}.`,
    ],
  },
  pests: {
    team: "guest_comm", kind: "decide", minutes: 60, step: "A colleague will call you",
    task: ({ ru, name }) => `${name} reports pests in ${ru?.name}: call, get photos, offer a move`,
    say: ({ by }) => [
      "I am very sorry, and thank you for telling us. You do not have to stay in the flat if you do not want to.",
      "Could you send a photo of what you found?",
      `A colleague will call you ${by} to find a solution.`,
    ],
  },
  pets: {
    team: "guest_comm", kind: "decide", minutes: 240, step: "Checking the house rules",
    task: ({ ru, text }) => `Pet question for ${ru?.name}: "${text.slice(0, 80)}". Check the unit and building rules`,
    say: ({ by }) => [
      "Thanks for asking! I am checking the rules of the flat and the building for pets.",
      `You will have an answer ${by}.`,
    ],
  },
  item_request: {
    team: "cleaning", kind: "deliver", minutes: 240, step: "Cleaning partner asked",
    task: ({ ru, text }) => (LOST.test(text) ? `Look for the guest's lost item in ${ru?.name}: "${text.slice(0, 80)}"` : `Bring to ${ru?.name}: "${text.slice(0, 80)}"`),
    say: ({ by, text }) => LOST.test(text)
      ? ["Thank you for telling us. I have asked our cleaning team to look for it in the flat.", `I will let you know ${by}.`]
      : ["Of course! I have asked our cleaning partner to bring it to your flat.", `I will confirm the time ${by}.`],
  },
};

export const hasGeneral = (type: string) => !!GENERAL[type];

/** True when this guest should get the general version of a playbook. */
export function useGeneral(type: string, resId: string) {
  return hasGeneral(type) && !(SCRIPTED[type] || []).includes(resId);
}

export function generalOpen(type: string, { c, res, ru, u, text = "" }: Ctx): Brief {
  const g = GENERAL[type];
  const danger = u?.urgencySignals.includes("danger");
  const health = !!u?.urgencySignals.includes("health");
  const kids = !!u?.urgencySignals.includes("child") || (res?.guest?.composition?.children ?? 0) + (res?.guest?.composition?.infants ?? 0) > 0;
  // a question or a request (a cot, a later check-out) is not more urgent because a child is mentioned
  const request = ["item_request", "turnover", "extension", "pets"].includes(type);
  const urgent = danger || health || (!request && (kids || (u?.urgency ?? 0) >= 2.5));
  const minutes = urgent ? Math.min(g.minutes, 60) : g.minutes;
  const dueAt = addMin(world.now, minutes);
  const person = g.team === "pm" ? onCallPm(ru?.unit) : g.team === "cleaning" ? cleaningPartnerFor(ru?.unit) : undefined;
  addTaskTo(c, {
    title: g.task({ ru, name: guestName(res), text }),
    detail: `General steps of the "${type}" playbook. No known history for this flat, so nothing is assumed.`,
    team: g.team, assignee: person, kind: g.kind, due: dueAt, rule: `${type}.general`,
    why: "The playbook's general steps: right team, right due time, nothing assumed about this flat",
  });
  if (urgent) escalate(c, c.priority === "urgent" ? "urgent" : "high", `${danger ? "Danger" : health ? "Health" : kids ? "A child is affected" : "High urgency"} (Gemini Decision 1)`);
  if (type === "pests" && c.priority !== "urgent") escalate(c, "high", "Pests: the guest may not be able to stay");
  guestUpdate(c, 1, g.step);
  c.nextGuestUpdateDue = dueAt;
  c.facts.general = true;
  timeline(c, { actor: "Baton", kind: "note", text: `General playbook: ${TEAMS[g.team].label}${person ? ` (${person})` : ""} by ${hhmm(dueAt)}`, why: "No known history for this flat, so the reply only says what is true for this guest" });
  return {
    handover: true,
    say: g.say({ ru, by: when(dueAt), kids, health, text }).filter(Boolean),
  };
}
