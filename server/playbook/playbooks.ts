// THE PLAYBOOK. What to do in a case: which steps, which team, when to escalate, what the
// guest gets told. Written from HOW_WE_WORK.md, the knowledge entries and the unit notes,
// plus rules we added where the pack says "this lives in people's heads".
//
// Each playbook has a declarative part (shown in the UI, given to the AI as guardrails)
// and an `open` function that turns a concrete situation into tasks for teams.
import type { Case, Task, TeamKey, Understanding, Priority } from "../types.js";
import {
  world, resolveUnit, unitById, resById, guestName, hhmm, dayLabel, at, ymd, addMin, isWeekend, onCallPm,
  cleaningPartnerFor, reservationsOfUnit, arrivalMs, isInHouse, nextArrivalAfter, cityOf, buildingOf, propertyOf, departureMs, tasksOf, localHour,
} from "../store.js";
import { addTaskTo, timeline, escalate, addFlag, guestUpdate, setTask, setStatus, scopeFor } from "../engine.js";
import { suggestCompensation, nightsOf, COMPENSATION } from "./ontology.js";
import { bestKeyboxCode, unitConflicts, knowledgeText, contactOf } from "../facts.js";
import { relocationCandidates, bestRelocation, freeWindows, isFree, describeRes } from "../availability.js";

export interface Brief {
  say: string[]; // facts and promises the reply must contain (already checked against the playbook)
  dontSay?: string[];
  handover: boolean; // a person from Guest Communication must look at it
  verify?: { purpose: string; reveal: string }; // identity check before revealing codes
  resolvedByAI?: boolean;
}

export interface Ctx {
  c: Case;
  res?: any;
  ru?: ReturnType<typeof resolveUnit>;
  u?: Understanding;
  text?: string;
}

export interface PlaybookDef {
  key: string;
  name: string;
  group: string;
  scope: "reservation" | "unit" | "building" | "property" | "portfolio";
  basePriority: Priority;
  teams: TeamKey[];
  detect?: RegExp;
  description: string;
  selfHelp: string[];
  steps: { title: string; team: TeamKey }[];
  escalation: string[];
  guestSteps: string[];
  neverDo: string[];
  tips: string[];
  closeWhen: string;
  sources: string[];
  lookups?: (ctx: Ctx) => string[];
  open?: (ctx: Ctx) => Brief;
  onTask?: (c: Case, t: Task) => void;
}

// ---------------------------------------------------------------- small helpers
const due = (min: number) => addMin(world.now, min);
const when = (ms: number) => (ymd(ms) === ymd(world.now) ? `today ${hhmm(ms)}` : `${dayLabel(ms)} ${hhmm(ms)}`);
const first = (r: any) => r?.guest?.firstName || "there";
const hasKids = (r: any, u?: Understanding) =>
  (r?.guest?.composition?.children ?? 0) + (r?.guest?.composition?.infants ?? 0) > 0 ||
  /son|daughter|child|kid|baby|tochter|sohn|kind|year old/i.test(r?.operationalData?.guestNotes || "") ||
  !!u?.urgencySignals.includes("child");
const nextMonday = (h = "09:00") => {
  let t = world.now;
  for (let i = 0; i < 8; i++) {
    t += 86_400_000;
    if (new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "long" }).format(t) === "Monday") break;
  }
  return at(ymd(t), h);
};
const nextWorkingDay = (h = "09:00") => (isWeekend(world.now) || localHour(world.now) > 16 ? nextMonday(h) : at(ymd(world.now + 86_400_000), h));
const isVienna = (ru: any) => ru?.cityName === "Wien";
const pmPerson = (ru: any) => onCallPm(ru?.unit);

/** Check the next guest arriving into a unit with an open problem (rule G13). */
function nextGuestCheck(c: Case, ru: any, res: any, what: string) {
  if (!ru) return;
  const after = res ? departureMs(res) - 3600_000 : world.now;
  const next = nextArrivalAfter(ru.id, after, res?.resourceId);
  if (!next) return;
  const hoursAway = (arrivalMs(next) - world.now) / 3600_000;
  if (hoursAway > 24 * 6) return;
  if (!c.scope.reservationIds.includes(next.resourceId)) c.scope.reservationIds.push(next.resourceId);
  c.facts.nextGuest = { id: next.resourceId, name: guestName(next), arrival: arrivalMs(next) };
  addTaskTo(c, {
    title: `Go / no-go for next guest: ${guestName(next)} arrives ${when(arrivalMs(next))}`,
    detail: `${what} must be fixed and checked before ${guestName(next)} (${next.channelName}, ${next.guest?.composition?.numberOfGuests} guests) arrives. If not fixed 24h before arrival: hold a replacement and tell the guest.`,
    team: "pm",
    assignee: pmPerson(ru),
    kind: "check",
    due: arrivalMs(next) - 24 * 3600_000,
    rule: "G13.next_guest",
    tags: [`next_guest:${next.resourceId}`],
    why: "Rule G13: a unit with an open problem is checked before the next arrival",
  });
}

function compensationTask(c: Case, res: any, nights: number, severity: keyof typeof COMPENSATION.severity, reason: string, extraEur = 0) {
  if (!res) return;
  const s = suggestCompensation(res, nights, severity, extraEur);
  c.compensation = { suggestedPct: s.pct, suggestedEur: s.eur, approver: s.approver, reason };
  const team: TeamKey = s.approver === "guest_comm" ? "guest_comm" : "guest_experience";
  const gxAway = team === "guest_experience" && isWeekend(world.now);
  addTaskTo(c, {
    title: `Compensation: suggest ${s.eur} EUR (${s.pct}% of stay)`,
    detail: `${reason}. ${nights} night(s) affected, severity "${severity}", nightly rate ${s.rate} EUR. ${s.approver === "guest_comm" ? "Within Guest Communication limits." : s.approver === "guest_experience" ? `Above GC limits (${COMPENSATION.gcMaxEur} EUR / ${COMPENSATION.gcMaxPctOfStay}%), Guest Experience approves.` : "Large: senior + Finance approve."}${gxAway ? " Guest Experience is back Monday 09:00." : ""} Offer only after the fix (rule G1).`,
    team,
    kind: "approve",
    due: gxAway ? nextMonday("10:00") : due(24 * 60),
    rule: "G1.compensation",
    options: [
      { id: "offer", label: `Offer ${s.eur} EUR` },
      { id: "smaller", label: `Offer ${Math.round(s.eur * 0.6)} EUR` },
      { id: "none", label: "No compensation" },
    ],
    why: "Fix first, compensate second (G1). Limits from the playbook ontology.",
  });
}

// ---------------------------------------------------------------- safety first
// Danger to people beats every other playbook, for every guest, scripted or not.
const HAZARD = {
  gas: /\bgas\b[^.?!]{0,30}\b(smell|smells|leak|leaking)|\b(smell|smells|smelling)\b[^.?!]{0,20}\bgas\b|gas ?leak|gasgeruch|riecht nach gas|odeur de gaz|olor a gas|huele a gas|odore di gas|puzza di gas/i,
  fire: /\bfire\b|\bflames?\b|\bbrennt\b|\bfeuer\b|incendie|\bfuego\b|incendio|full of smoke|smoke (is )?(coming|everywhere)|\brauch\b/i,
  co: /carbon monoxide|kohlenmonoxid|\bco[- ]?(alarm|melder)\b/i,
  water: /\bflood(ed|ing)?\b|burst pipe|pipe (has )?burst|rohrbruch|überschwemm|water everywhere|wasser überall|inondation|inundaci|allagat/i,
  electric: /\bsparks?\b|\bfunken\b|electric shock|stromschlag|burning smell|smells? (like|of) burning|brandgeruch|smoke from the (socket|plug|outlet)/i,
};
export const EMERGENCY_RX = new RegExp(Object.values(HAZARD).map((r) => r.source).join("|"), "i");

const EMERGENCY: PlaybookDef = {
  key: "emergency",
  name: "Emergency: gas, fire, smoke, flooding",
  group: "Safety",
  scope: "unit",
  basePriority: "urgent",
  teams: ["central_ops", "pm"],
  detect: EMERGENCY_RX,
  description: "danger to people right now: smell of gas, fire or smoke, carbon monoxide, sparks, a burst pipe or flooding",
  selfHelp: ["Safety instructions first, in the guest's language", "112 for fire brigade, police and ambulance"],
  steps: [
    { title: "Safety instructions to the guest at once (leave, 112)", team: "ai_agent" },
    { title: "Call the guest within 5 minutes, stay on the line until everyone is safe", team: "central_ops" },
    { title: "On-call PM sends help (gas emergency, plumber, electrician) and informs the owner", team: "pm" },
  ],
  escalation: ["Always urgent. Anyone hurt or in danger: 112 first, then the on-call PM"],
  guestSteps: ["Safety first", "Arbio is calling you", "Help is on the way", "Safe again"],
  neverDo: ["Ask the guest to troubleshoot", "Make the guest wait for an answer", "Talk about money before everyone is safe"],
  tips: ["The AI never decides that it is safe. A person calls."],
  closeWhen: "Everyone is safe, the cause is fixed, the owner is informed.",
  sources: ["HOW_WE_WORK: safety first", "EU emergency number 112"],
  open: ({ c, res, ru, text = "" }) => {
    const hazard = (Object.keys(HAZARD) as (keyof typeof HAZARD)[]).find((k) => HAZARD[k].test(text)) || "other";
    const what = { gas: "Smell of gas", fire: "Fire or smoke", co: "Carbon monoxide alarm", water: "Burst pipe or flooding", electric: "Sparks or burning smell", other: "Guest in danger" }[hazard];
    c.title = `${what} · ${ru?.name}`;
    addTaskTo(c, {
      title: `Call ${guestName(res)} now and stay on the line until everyone is safe`,
      team: "central_ops", kind: "call", due: due(5), rule: "emergency.call",
      why: "Safety first: a person calls within 5 minutes, the AI never decides it is safe",
    });
    addTaskTo(c, {
      title: hazard === "gas" ? "Gas: call the gas emergency line / fire brigade, then the owner"
        : hazard === "water" ? "Send the on-call plumber, check the flat below, inform the owner"
        : hazard === "electric" ? "Send an electrician, inform the owner"
        : hazard === "fire" || hazard === "co" ? "Fire brigade informed? Go to the building, inform the owner"
        : "Go to the guest or send help, inform the owner",
      team: "pm", assignee: pmPerson(ru), kind: "visit", due: due(30), rule: "emergency.onsite",
    });
    guestUpdate(c, 1, "Arbio is calling you now.");
    const call = "Our on-call colleague is calling you right now.";
    const say: Record<string, string[]> = {
      gas: ["Please leave the flat now and take everyone with you.", "Do not switch any lights or appliances on or off, do not use a lighter or matches, and do not ring doorbells.", "Once you are outside, call the fire brigade on 112.", call],
      fire: ["Please leave the flat now, close the door behind you and do not use the lift.", "Call the fire brigade on 112 once you are outside.", call],
      co: ["Please open the windows and leave the flat now with everyone.", "Call 112 from outside, especially if anyone feels dizzy or has a headache.", call],
      water: ["If you can do it safely, close the main water valve (often under the kitchen sink or in the bathroom) and keep away from sockets near the water.", "Please do not worry about the damage, your safety comes first.", `${call} We are sending a plumber.`],
      electric: ["Please do not touch the device or the socket. If you can safely reach the fuse box, switch off the fuse for that room.", "If there is smoke or fire, leave the flat and call 112.", call],
      other: ["If anyone is in danger or hurt, please call 112 now.", call],
    };
    return { handover: true, say: say[hazard] };
  },
};

// ---------------------------------------------------------------- the playbooks
export const PLAYBOOKS: PlaybookDef[] = [
  EMERGENCY,
  // ============================================================== HEATING, OWN BOILER
  {
    key: "heating_unit",
    name: "No heating or hot water (flat's own boiler)",
    group: "Heating & water",
    scope: "reservation",
    basePriority: "high",
    teams: ["ai_agent", "guest_comm", "pm", "technician", "owner"],
    detect: /heat|boiler|radiator|hot water|cold shower|ice cold|F\.?\s?2[2-9]|heizung|warmwasser|therme|freez|getting colder|heater|kalt|froid|chauffage/i,
    description: "Flat has its own gas boiler (Gastherme) and there is no heating or hot water.",
    selfHelp: ["Boiler reset once (F.28/F.29: hold the flame button 3 s, wait 2 min)", "Electric heater from the hallway cupboard", "Safety: never heat with the oven or gas stove"],
    steps: [
      { title: "Guest tries one reset (AI gives the steps from the boiler knowledge entry)", team: "ai_agent" },
      { title: "Second error within the hour: call the technician (weekend: emergency service)", team: "pm" },
      { title: "Child, illness or <17°C: bring extra heaters now", team: "pm" },
      { title: "Repair over 300 EUR or new boiler: owner consent first", team: "pm" },
      { title: "Update the guest every 30 minutes until a time is confirmed", team: "guest_comm" },
      { title: "No safe fix tonight + child: decide hotel or move", team: "pm" },
      { title: "Check the flat before the next guest arrives", team: "pm" },
    ],
    escalation: ["Child under 3 or illness → urgent", "Technician cannot fix today → relocation decision", "Fix not confirmed 24h before next arrival → hold replacement"],
    guestSteps: ["Problem received", "Technician booked", "Repair in progress", "Fixed and confirmed"],
    neverDo: ["Promise a technician time before PM confirmed it", "Ask the guest to refill boiler pressure", "Offer money before the fix"],
    tips: ["Lindenhof owner (Frau Weiß) wants a call before any repair over 300 EUR, and is out of office on weekends.", "Kowalczyk sent an offer for a new boiler (4,380 EUR) on 26.11. This is the 2nd F.28 in Loft 31 this month (Owen Garrity, 11.11.)."],
    closeWhen: "Guest confirms heating and hot water work, and was told what happens next.",
    sources: ["HOW_WE_WORK §7, §11", "Knowledge: Gastherme Vaillant ecoTEC", "Property notes Lindenhof"],
    open: ({ c, res, ru, u }) => {
      const kids = hasKids(res, u);
      const tried = /reset|did it|worked for|again|wieder|already/i.test(c.facts.history || "") || !!u?.entities?.resetTried;
      if (kids) { addFlag(c, "child"); escalate(c, "urgent", "Child in a cold flat (rule: child under 3 or illness → urgent)"); }
      addFlag(c, "weekend_rates");
      const pm = pmPerson(ru);
      addTaskTo(c, {
        title: "Call Haustechnik Kowalczyk: earliest visit today vs. Monday",
        detail: `Weekend emergency service has a surcharge (180 EUR call-out + hours). Ask for both options and pick one. Phone ${contactOf("Haustechnik Kowalczyk")}.`,
        team: "pm", assignee: pm, kind: "call", due: due(30), contact: contactOf("Haustechnik Kowalczyk"),
        rule: "heat.call_technician", tags: [`call:technician:${ru?.id}`],
        options: [
          { id: "today", label: "Today 16:00 · weekend surcharge", detail: "180 EUR call-out + hours. Over 300 EUR → owner call." },
          { id: "monday", label: "Monday 08:00 · normal rate", detail: "Two more cold nights → relocation decision." },
        ],
        why: "Reset already failed → technician (Knowledge: Gastherme F.28)",
      });
      if (kids || u?.urgencySignals.includes("cold")) {
        addTaskTo(c, {
          title: "Bring a second electric heater for the bedroom",
          detail: `${pm} is on call with a car and the spare keys box. Bedroom is under the roof.`,
          team: "pm", assignee: pm, kind: "deliver", due: due(90), rule: "heat.second_heater", tags: [`visit:${ru?.id}`],
          why: "Child in a cold flat → mitigate now, do not wait for the repair",
        });
      }
      const offer = world.emails.find((e: any) => /Gastherme/i.test(e.subject) && /4\.380|Angebot/i.test(e.subject + e.body));
      if (offer && ru?.propertyName === "Lindenhof") {
        c.facts.boilerOffer = "Kowalczyk offer 26.11: new Vaillant ecoTEC plus 4,380 EUR, delivery 2 to 3 weeks";
        addTaskTo(c, {
          title: "Ask owner (Frau Weiß) to decide on the boiler replacement offer",
          detail: "Boiler from 2009, second F.28 failure this month. Offer from Kowalczyk: 4,380 EUR incl. installation (email 26.11). Owner wants a call before any repair over 300 EUR.",
          team: "pm", assignee: "Jonas Albrecht", kind: "call", due: nextMonday("10:00"),
          rule: "heat.owner_boiler", tags: ["owner_contacted:lindenhof"],
          why: "G6: repairs above budget need the owner's consent. Found the open offer in the ops mailbox.",
        });
      }
      nextGuestCheck(c, ru, res, "Heating and hot water");
      c.nextGuestUpdateDue = due(30);
      guestUpdate(c, 0, "We are booking a heating technician. Next update by " + hhmm(due(30)) + ".");
      return {
        handover: true,
        say: [
          tried ? "Thanks for trying the reset already. Since the error came back, no more resets are needed." : "Please try one reset: hold the round button with the flame symbol for about 3 seconds and wait 2 minutes.",
          `Our on-call colleague is calling the heating technician right now. I will tell you the confirmed time by ${hhmm(due(30))} at the latest.`,
          kids || u?.urgencySignals.includes("cold") ? "We are also arranging a second electric heater for the bedroom and will confirm when it arrives." : "",
          "Until then, keep the heater in the room where your son sleeps and keep that door closed. Please do not use the oven or the gas stove for heating.",
        ].filter(Boolean),
        dontSay: ["A technician time before it is confirmed", "Any money amount"],
      };
    },
    onTask: (c, t) => {
      if (t.rule === "heat.call_technician" && t.chosen) {
        const res = resById(c.primaryReservationId);
        const ru = resolveUnit(c.scope.unitIds[0]);
        if (t.chosen === "today") {
          const visit = at(ymd(world.now), "16:00");
          addTaskTo(c, {
            title: "Repair boiler today 16:00 (weekend emergency service)",
            team: "technician", assignee: "Haustechnik Kowalczyk", kind: "repair", due: visit,
            rule: "heat.repair_today", tags: [`technician_visit_today:${ru?.id}`],
            why: "Technician option chosen: today 16:00",
          });
          addTaskTo(c, {
            title: "Tell owner: weekend call-out ≈ 180 EUR + hours (over 300 EUR likely)",
            team: "pm", assignee: pmPerson(ru), kind: "notify", due: due(60),
            rule: "heat.owner_cost", tags: ["owner_contacted:lindenhof"],
            why: "G6: owner wants a call before any repair over 300 EUR",
          });
          guestUpdate(c, 1, `Technician booked for today 16:00.`);
          c.facts.technicianAt = visit;
        } else {
          addTaskTo(c, {
            title: "Repair boiler Monday 08:00 (normal rate)",
            team: "technician", assignee: "Haustechnik Kowalczyk", kind: "repair", due: nextMonday("08:00"),
            rule: "heat.repair_monday", tags: [`technician_monday:${ru?.id}`],
          });
          relocationDecision(c, res, ru, "Two more nights without heating until Monday");
          guestUpdate(c, 1, "Technician booked for Monday 08:00. We are deciding about tonight.");
        }
      }
      if (t.rule === "heat.repair_today" && t.status === "done") {
        setStatus(c, "fixed", "Baton", "Technician reported the fix");
        guestUpdate(c, 3, "Heating and hot water work again.");
      }
    },
    lookups: ({ ru }) => [`Notdienst Apotheke near ${ru?.address}`, `hotel family room near ${ru?.address} tonight`],
  },

  // ============================================================== BUILDING OUTAGE (central systems)
  {
    key: "building_outage",
    name: "Building-wide outage (central heating, hot water, water, power, lift, house door)",
    group: "Heating & water",
    scope: "building",
    basePriority: "high",
    teams: ["ai_agent", "guest_comm", "building_mgmt", "pm"],
    description: "Central heating or hot water of the whole building (or another common system) is down. Not Arbio's system.",
    selfHelp: ["Let water run 1 minute (long pipes)", "Check the ops mailbox for building management notices", "Tell every guest in the building, not only the one who wrote"],
    steps: [
      { title: "Danger? If yes: 112 and call the PM lead on duty", team: "guest_comm" },
      { title: "Building or only this flat? (neighbours, notice in the staircase, mailbox)", team: "ai_agent" },
      { title: "First message to the guest within 5 minutes saying what happens next", team: "ai_agent" },
      { title: "Call the building management emergency line, log every call", team: "pm" },
      { title: "Tell all guests in the building, including arrivals today", team: "guest_comm" },
      { title: "No plan in 60 min: PM lead decides money or move", team: "pm" },
      { title: "End of shift: mark solved / contained / open and hand over", team: "guest_comm" },
    ],
    escalation: ["No answer from building management in 15 min → call again", "No plan in 60 min → PM lead decides"],
    guestSteps: ["Problem received", "Cause found", "Building management working", "Back and confirmed"],
    neverDo: ["Touch central heating, hot water, lift or building wiring (not ours)", "Promise a fix time the building management did not give"],
    tips: ["Front building Lindenhof: central heating by HV Brandl, emergency line 030 23125 299. Boiler room is locked, we have no key.", "The owner forwarded HV Brandl's maintenance notice on Fri 18:47. Nobody told the guests."],
    closeWhen: "Building management confirms the system works, every affected guest was told.",
    sources: ["HOW_WE_WORK §11", "Knowledge: Lindenhof heating and hot water", "Email 27.11 18:47 (owner forwarded HV notice)"],
    open: ({ c, res, ru }) => {
      const notice = world.emails.find((e: any) => /Wartung|maintenance|Heizung/i.test(e.subject) && ru?.address && e.body.includes((ru.address as string).split(",")[0].replace("Straße", "Str.")));
      const bld = ru ? buildingOf(ru.unit) : null;
      const unitsInBld = world.units.filter((u: any) => buildingOf(u)?.resourceId === bld?.resourceId);
      const affected = unitsInBld.flatMap((u: any) => reservationsOfUnit(u.resourceId).filter((r: any) => isInHouse(r) || (r.arrivalDate === ymd(world.now))));
      c.scope = scopeFor("building", { unitIds: unitsInBld.map((u: any) => u.resourceId), reservationIds: affected.map((r: any) => r.resourceId), label: `${ru?.buildingName} (${unitsInBld.length} flats)` });
      c.primaryReservationId = res?.resourceId;
      if (notice) {
        c.facts.notice = { from: notice.from.name, at: notice.receivedAt, text: "Circulation pump of the central heating is replaced Sat 28.11, 08:00 to ~16:00. No hot water and no heating in the front building." };
        timeline(c, { actor: "Baton", kind: "note", text: "Cause found in the ops mailbox: HV Brandl maintenance 08:00 to ~16:00 (forwarded by owner Fri 18:47).", why: "Rule: check the mailbox for building notices before sending anyone" });
      }
      addTaskTo(c, {
        title: `Tell all guests in the ${ru?.buildingName}: no heating / hot water until ~16:00`,
        detail: affected.map((r: any) => `• ${describeRes(r)}`).join("\n"),
        team: "guest_comm", kind: "notify", due: due(20), rule: "bld.notify_all",
        tags: affected.map((r: any) => `told_outage:${r.resourceId}`),
        why: "A building problem affects every flat in the building, not only the guest who wrote",
      });
      addTaskTo(c, {
        title: "Check heating and hot water are back after 16:00 (else call HV Brandl emergency line)",
        detail: "HV Brandl emergency line (weekend): 030 23125 299. If not back: no fix before morning is likely. Then extra heaters / move.",
        team: "pm", assignee: pmPerson(ru), kind: "check", due: at(ymd(world.now), "16:30"), contact: "030 23125 299",
        rule: "bld.check_back", tags: ["call:building_mgmt"],
        why: "HOW_WE_WORK §11: log every call, update guests every 30 min",
      });
      addTaskTo(c, {
        title: "Ask HV Brandl why the notice reached guests too late, add their notices to the guest messages",
        team: "pm", assignee: "Jonas Albrecht", kind: "call", due: nextMonday("10:00"), rule: "bld.process_fix",
      });
      compensationTask(c, res, 1, "minor", "Morning without hot water and heating, building maintenance");
      c.nextGuestUpdateDue = due(30);
      guestUpdate(c, notice ? 2 : 1, notice ? "Building maintenance until ~16:00. Then heating and hot water come back." : "We are checking with the building management.");
      return {
        handover: false,
        say: notice
          ? [
              "It is not your flat: the building management is replacing the pump of the building's central heating today, from 08:00 to about 16:00. Until then there is no hot water and no heating in the whole front building.",
              "We got this notice too late and should have told you before. I am sorry.",
              "We will check at 16:30 that everything works again and message you.",
            ]
          : ["It looks like the central system of the building. We are calling the building management now and will update you within 30 minutes."],
      };
    },
  },

  // ============================================================== ACCESS
  {
    key: "access",
    name: "Guest cannot get into the flat",
    group: "Access",
    scope: "reservation",
    basePriority: "urgent",
    teams: ["ai_agent", "guest_comm", "pm", "cleaning", "technician"],
    detect: /(door|keypad|code|lock|tür|porte|porta).{0,40}(not|n't|blink|red|open|funktion|marche)|locked out|can.?t get in|cannot get in|key ?box|which code|standing outside/i,
    description: "Guest stands in front of a door that does not open: apartment smart lock, house door, gate or key box.",
    selfHelp: ["Check device status (battery, reachable, last code entries)", "Backup key box code, only after identity check", "Stay in contact until the guest confirms they are inside"],
    steps: [
      { title: "Danger? (child locked inside, medical) → 112 first", team: "ai_agent" },
      { title: "Read the lock: battery, online, which doors already opened with the code", team: "ai_agent" },
      { title: "Remote open or backup code. Verify identity before any code (2FA)", team: "ai_agent" },
      { title: "Backup key used → job stays open until the key is back", team: "cleaning" },
      { title: "Still no way in: PM on call with spare keys, locksmith, or move (must be offered)", team: "pm" },
      { title: "Fix the cause (batteries, code sync)", team: "pm" },
    ],
    escalation: ["Backup fails → PM on call drives over", "No way in within 60 min → move (refund if guest declines)"],
    guestSteps: ["Problem received", "Identity verified", "Backup access sent", "You're inside"],
    neverDo: ["Give any code before the guest's identity is verified", "End the conversation before the guest confirms they are inside"],
    tips: ["Studio 11: keypad blinking red = lock not reached, very often the lock battery (4x AA inside the door).", "Key box code differs between unit notes (2580) and knowledge (1937). Ask whoever is on site to confirm."],
    closeWhen: "Guest is inside, the cause is fixed, the backup key is back in the box.",
    sources: ["HOW_WE_WORK §6", "Knowledge: Studio 11 door and keypad", "smart_locks.json devices"],
    open: ({ c, res, ru, u }) => {
      if (u?.urgencySignals.includes("danger") || u?.urgencySignals.includes("medical")) addFlag(c, "danger");
      const step = ru?.checkInSteps.find((s: any) => s.accessPoint === "apartment_door" && s.lock?.smartLockResourceId);
      const lock = step ? world.locks.devices.find((d: any) => d.resourceId === step.lock.smartLockResourceId) : null;
      c.facts.lock = lock ? { name: lock.name, battery: lock.batteryLevel, status: lock.status, unreachable: !!c.facts.lockUnreachable } : null;
      const code = ru ? bestKeyboxCode(ru.id) : undefined;
      const conflicts = ru ? unitConflicts(ru.id).filter((x) => x.fact.includes("key box")) : [];
      c.conflicts.push(...conflicts);
      const verified = world.verifications[res?.resourceId]?.verifiedAt;
      const pm = pmPerson(ru);
      addTaskTo(c, {
        title: "Stand by with the spare keys box in case the key box code fails",
        detail: `${pm} has a car and the spare keys box. ${conflicts.length ? "Key box code is uncertain (sources disagree)." : ""}`,
        team: "pm", assignee: pm, kind: "visit", due: due(30), rule: "access.standby", tags: [`standby:${res?.resourceId}`],
        why: "HOW_WE_WORK §6: if the backup fails, PM on call / locksmith / move",
      });
      if (lock?.provider === "vendor_b") {
        addTaskTo(c, {
          title: `Change smart lock batteries (4x AA inside the door) · ${lock.name}`,
          team: "pm", assignee: pm, kind: "repair", due: due(12 * 60), rule: "access.batteries", tags: [`batteries:${lock.resourceId}`],
          why: "Keypad blinks red = lock not reached, usually the lock battery (Knowledge: Studio 11)",
        });
      }
      const dep = res ? departureMs(res) : due(24 * 60);
      addTaskTo(c, {
        title: "Check the backup key is back in the key box at the next cleaning",
        team: "cleaning", assignee: world.jobs.find((j: any) => j.reservationResourceId === res?.resourceId)?.assignees?.[0], kind: "check", due: dep + 3600_000,
        rule: "access.key_return", tags: ["key_return"],
        why: "HOW_WE_WORK §6.3: from the moment the backup key is used, a job stays open until it is back",
      });
      guestUpdate(c, 0, "We are getting you in. Please verify your phone number.");
      const where = ru?.checkInSteps.find((s: any) => s.lock?.classification === "backup")?.accessMethods?.[0]?.instructions || "The key box is in the bike room.";
      return {
        handover: false,
        say: [
          "I am sorry, I will get you in right now.",
          lock?.batteryLevel != null && lock.batteryLevel < 20 ? "The lock of your apartment door has a very low battery, so the keypad cannot reach it. That is why it blinks red. It is not your code." : "",
          verified ? "" : "For your security I need to confirm it is you before I share a backup code: I have sent a code by SMS to the phone number on your booking.",
        ].filter(Boolean),
        verify: code
          ? { purpose: "backup_code", reveal: `${where.replace("Ask us for the code.", "").replace(/^Only if the keypad does not work:\s*/i, "").replace(/^a key box/, "The key box")} The key box code is ${code.value}. Take the key, open the apartment door with it, and keep the key with you during your stay. Please write me when you are inside.` }
          : undefined,
        dontSay: ["The code before verification"],
      };
    },
  },

  // ============================================================== MOULD / HEALTH
  {
    key: "mould",
    name: "Mould or damp, health concern",
    group: "Repairs",
    scope: "unit",
    basePriority: "high",
    teams: ["ai_agent", "guest_comm", "central_ops", "pm", "guest_experience", "owner"],
    detect: /mou?ld|schimmel|moisissure|muffa|damp|black spots/i,
    description: "Visible mould or damp, possibly with a health risk (asthma, children).",
    selfHelp: ["Ask for photos", "Health first: doctor on call 116117 (DE), 1450 (AT), emergencies 112"],
    steps: [
      { title: "Apologise, never blame the guest, get photos", team: "ai_agent" },
      { title: "Health risk (asthma, children) → offer a move, hold the replacement first", team: "guest_comm" },
      { title: "Search: same building → same property → city, same size", team: "central_ops" },
      { title: "No flat free → hotel or free cancellation of remaining nights", team: "guest_experience" },
      { title: "Inspect and treat, inform the owner in writing", team: "pm" },
      { title: "Block or fix before the next guest", team: "pm" },
    ],
    escalation: ["Health symptoms → high/urgent", "Guest asked for a deadline → answer before it"],
    guestSteps: ["Problem received", "Looking for another place", "New place confirmed", "Moved and settled"],
    neverDo: ["Blame the guest for not airing", "Share the internal mould history with the guest", "Offer a flat before it is held"],
    tips: ["Garden Flat 02 had mould complaints 03/2025, 01/2026, 10/2026 (15% refund). The owner blames guests and will not pay for a move (be ready for that).", "The next guests arrive 03.12. The flat should not be sold until it is treated."],
    closeWhen: "Guest is in a healthy place and confirmed it, flat treated or blocked.",
    sources: ["HOW_WE_WORK §10", "Knowledge: Garden Flat 02 mould history", "Unit notes"],
    open: ({ c, res, ru, u }) => {
      const kids = hasKids(res, u);
      if (kids || u?.urgencySignals.includes("health")) { addFlag(c, "health"); escalate(c, "urgent", "Child with asthma, mould in the flat (health first)"); }
      relocationDecision(c, res, ru, "Health risk from mould");
      addTaskTo(c, {
        title: "Mould inspection and treatment, inform owner in writing",
        detail: "4th complaint in 20 months (03/2025, 01/2026, 10/2026, now). Painter treated 16.10, dehumidifier since 21.10, still back. Owner (Frau Weiß) says guests do not ventilate. Send photos + history in writing.",
        team: "pm", assignee: "Jonas Albrecht", kind: "repair", due: nextMonday("10:00"), rule: "mould.treat", tags: ["owner_contacted:lindenhof"],
        why: "G6: owner talks only to PM; structural problem needs owner decision",
      });
      nextGuestCheck(c, ru, res, "Mould");
      guestUpdate(c, 1, `We are looking for another place for your last nights. Answer before 18:00.`);
      return {
        handover: true,
        say: [
          "Thank you for the photos, and I am sorry. You did nothing wrong.",
          "Your daughter's health comes first. If her breathing gets worse, call the doctor on call (116117) or 112.",
          `We are looking for another place for your remaining nights and will tell you before 18:00.`,
        ],
        dontSay: ["The mould history of the flat", "That airing would help"],
      };
    },
  },

  // ============================================================== NOT CLEAN
  {
    key: "not_clean",
    name: "Flat not clean or incomplete on arrival",
    group: "Cleaning",
    scope: "reservation",
    basePriority: "high",
    teams: ["ai_agent", "guest_comm", "cleaning", "guest_experience", "pm"],
    detect: /dirty|not clean|trash|towel|beds? (are |were )?not made|not made|sofa ?bed|unmade|hair|stain|sucio|schmutzig|dreckig|sale\b/i,
    description: "Trash, unmade beds, missing towels or dirt on arrival.",
    selfHelp: ["Ask for photos", "Point to spare towels / linen in the flat if the unit data lists them"],
    steps: [
      { title: "Apologise, ask for photos", team: "ai_agent" },
      { title: "Cleaning partner decides: quick clean / move / neither", team: "cleaning" },
      { title: "Quick clean: give the guest a time, a café tip", team: "guest_comm" },
      { title: "Quality check of the job that was marked finished", team: "pm" },
      { title: "Compensation within limits once fixed", team: "guest_comm" },
    ],
    escalation: ["No quick clean possible → move or cancel with full refund (Guest Experience)"],
    guestSteps: ["Problem received", "Cleaner on the way", "Cleaned", "Confirmed by you"],
    neverDo: ["Ask the guest to wait without saying until when"],
    tips: ["Unit notes Kanalblick Loft: 5 guests = 5 towel sets, sofa bed made only if more than 4 guests. The cleaner ticked every item at 13:20."],
    closeWhen: "Guest confirms the flat is complete and clean.",
    sources: ["HOW_WE_WORK §9", "Unit notes"],
    open: ({ c, res, ru }) => {
      const partner = cleaningPartnerFor(ru?.unit);
      const cleaner = world.jobs.find((j: any) => j.unitResourceId === ru?.id && j.department === "housekeeping" && j.scheduledDate === ymd(world.now))?.assignees?.[0];
      const eta = due(90);
      addTaskTo(c, {
        title: `Return visit ${ru?.name}: trash, make all beds and the sofa bed, bring missing towel sets`,
        detail: `${res?.guest?.composition?.numberOfGuests} guests booked. Unit rule: one towel set per guest, sofa bed made when more than 4 guests. ${partner}${cleaner ? ` (${cleaner} cleaned today)` : ""}.`,
        team: "cleaning", assignee: cleaner || partner, contact: contactOf(partner), kind: "clean", due: eta,
        rule: "clean.return_visit", tags: [`return_clean:${ru?.id}`],
        why: "HOW_WE_WORK §9: cleaning partner fixes it, guest gets a time",
      });
      addTaskTo(c, {
        title: "Quality check: departure cleaning was marked Finished with all items ticked",
        team: "pm", assignee: pmPerson(ru), kind: "check", due: nextMonday("12:00"), rule: "clean.quality",
        why: "The job was closed but the problem was there (HOW_WE_WORK §7: 'job closed but problem still there')",
      });
      compensationTask(c, res, 1, "moderate", "Flat incomplete on arrival");
      const towels = ru?.equipment.find((e: any) => /towel/i.test(e.name));
      guestUpdate(c, 1, `Cleaner comes back by ${hhmm(eta)}.`);
      return {
        handover: false,
        say: [
          "I am really sorry, this is not how the flat should look when you arrive.",
          towels ? `Extra towels are in the ${towels.location.toLowerCase()}, please use them right away.` : "",
          `Our cleaning partner will come back by ${hhmm(eta)} to take the trash out and make the beds and the sofa bed.`,
          "Could you send me a photo or two? It helps us fix this for good.",
        ].filter(Boolean),
      };
    },
  },

  // ============================================================== BROKEN ITEM / PROMISED AMENITY
  {
    key: "broken_item",
    name: "Something in the flat is broken",
    group: "Repairs",
    scope: "unit",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm", "pm", "technician", "central_ops"],
    detect: /broken|defekt|kaputt|does ?n[o']t work|not working|no funciona|ne marche pas|washing machine|dishwasher|tv|fridge/i,
    description: "An appliance or piece of equipment does not work.",
    selfHelp: ["Remote troubleshooting first, write down what was tried", "Point to alternatives (dryer, laundromat)"],
    steps: [
      { title: "Remote troubleshooting, write down what was tried", team: "ai_agent" },
      { title: "Repair job: type, description, photos, priority, due date", team: "pm" },
      { title: "PM decides fix / postpone / replace within budget", team: "pm" },
      { title: "Visits during a stay are announced, nobody enters if the guest says no", team: "guest_comm" },
      { title: "Fix unit data so the automatic replies stop promising it", team: "central_ops" },
    ],
    escalation: ["Essential item (heating, water, lock) → other playbooks", "Over budget → owner consent"],
    guestSteps: ["Problem received", "Alternative offered", "Repair planned", "Fixed"],
    neverDo: ["Let a technician promise dates or money to the guest"],
    tips: ["Kanalblick Loft washing machine is out of order since 20.11 (part ordered, ETA unknown), but the automatic reply told the guest there is one this morning."],
    closeWhen: "Item works again or the guest was given a fair alternative and the listing data is correct.",
    sources: ["HOW_WE_WORK §7", "equipmentAndAmenities status", "cleaning_and_repairs.json"],
    lookups: ({ ru }) => [`Waschsalon laundromat open Sunday near ${ru?.address}`],
    open: ({ c, res, ru, text }) => {
      const item = ru?.equipment.find((e: any) => (text || "").toLowerCase().includes(e.name.toLowerCase().split(" ")[0]) || (/wash|defekt/i.test(text || "") && /washing/i.test(e.name)));
      const known = item && item.status !== "operational";
      c.facts.item = item ? { name: item.name, status: item.status, note: item.statusNote } : null;
      if (known) {
        addFlag(c, "we_promised_it");
        addTaskTo(c, {
          title: `Chase technician for the ${item.name} part (ordered 20.11, no ETA)`,
          team: "pm", assignee: pmPerson(ru), kind: "call", due: nextMonday("10:00"), contact: contactOf("ElektroBlitz Berlin"), rule: "item.chase_part",
        });
        addTaskTo(c, {
          title: `Fix unit data: automatic reply promised a working ${item.name}`,
          detail: "Equipment is out_of_order but the automatic reply still answered 'yes'. Make the automatic replies read the equipment status.",
          team: "central_ops", assignee: "Felix Brandt", kind: "listing", due: due(6 * 60), rule: "listing.fix_amenity",
          why: "Rule G12: stale data that reaches guests is fixed at the source",
        });
        compensationTask(c, res, Math.min(2, nightsOf(res)), "minor", `${item.name} promised but broken`);
      } else {
        addTaskTo(c, {
          title: `Repair job: ${item?.name || "item"} in ${ru?.name}`,
          team: "pm", assignee: pmPerson(ru), kind: "repair", due: nextWorkingDay(), rule: "item.repair",
        });
      }
      guestUpdate(c, 1, known ? "We found you an alternative." : "Repair being planned.");
      const laundry = /laundromat|waschsalon|\d+\s?m\b|km/i.test(ru?.facilities?.laundry || "") ? ru?.facilities?.laundry : null;
      const dryer = ru?.equipment.find((e: any) => /dryer/i.test(e.name) && e.status === "operational");
      return {
        handover: !known,
        say: known
          ? [
              `You are right, and I am sorry: the ${item.name.toLowerCase()} is broken since last week and our automatic reply should not have said yes.`,
              dryer ? "The dryer in the bathroom works." : "",
              laundry ? `Closest option: ${laundry}` : "I am sending you the nearest laundromat that is open on Sunday.",
              "We will also make this up to you once you are back from your match.",
            ].filter(Boolean)
          : ["Thanks for telling me. Could you send a photo? I am creating a repair job and will tell you when the technician can come."],
      };
    },
  },

  // ============================================================== PARKING / GARAGE
  {
    key: "parking",
    name: "Parking and garage access",
    group: "Access",
    scope: "reservation",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm", "central_ops", "building_mgmt", "finops"],
    detect: /garage|parking|park(ed|en)?\b|remote|parkplatz|parcheggi|aparcamiento/i,
    description: "Guest cannot get into the garage or asks for a parking space.",
    selfHelp: ["Entry, remote location and cold-weather tip from the garage knowledge entry", "Street parking info"],
    steps: [
      { title: "Give entry and remote location from knowledge", team: "ai_agent" },
      { title: "Check the parking calendar, hold before payment link (never book before payment)", team: "guest_comm" },
      { title: "Fix the check-in guide if guests get stuck at the gate", team: "central_ops" },
      { title: "Unused paid parking → refund on request", team: "finops" },
    ],
    escalation: ["Spare remote is with the building management, weekdays only"],
    guestSteps: ["Problem received", "Instructions sent", "Parked"],
    neverDo: ["Send garage access before the parking payment arrived"],
    tips: ["Kanalblick garage entry is from Kanalgasse, NOT Am Kanalbogen. Remote: kitchen drawer left of the stove (the guest is outside with the car!). Spare remote only weekdays (HV Sommer)."],
    closeWhen: "Guest parked, or parking refunded.",
    sources: ["HOW_WE_WORK §4", "Knowledge: Kanalblick garage"],
    open: ({ c, ru }) => {
      const kn = knowledgeText("garage");
      addTaskTo(c, {
        title: "Check-in guide: tell guests to fetch the garage remote from the flat before driving in",
        detail: "Guests arrive by car and only learn at the gate that the remote is in the kitchen drawer.",
        team: "central_ops", assignee: "Felix Brandt", kind: "update", due: due(24 * 60), rule: "parking.guide",
        why: "Recurring failure: instructions assume the guest is already inside",
      });
      guestUpdate(c, 1, "Instructions sent.");
      return {
        resolvedByAI: true,
        handover: false,
        say: kn && ru?.propertyName === "Kanalblick"
          ? [
              "The garage remote is inside the flat: kitchen drawer left of the stove (black, 2 buttons, the upper one opens).",
              "Please park on the street for a moment, go up with your bags, and take the remote. The garage entry is from Kanalgasse, not Am Kanalbogen.",
              "In the cold the gate sometimes reacts slowly: press 2 or 3 times and wait 10 seconds. Your space is number 17, height limit 2.00 m.",
            ]
          : [ru?.parking?.instructions || "There is no parking on site. I will send you the closest garage."],
      };
    },
  },

  // ============================================================== TURNOVER: LATE CHECK-OUT / EARLY CHECK-IN
  {
    key: "turnover",
    name: "Late check-out / early check-in",
    group: "Stay changes",
    scope: "unit",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm", "cleaning"],
    detect: /late check-?out|stay until|bleiben|bis 1[1-4]|early check-?in|check in (at|before)|in die wohnung|früher|come in at|drop (our|the) bags in/i,
    description: "Departing guest wants to stay longer on the day, or arriving guest wants to come earlier. Both depend on the cleaning plan.",
    selfHelp: ["Read the cleaning plan: who cleans, when, how long", "Same-day arrival? Then late check-out only until the cleaner starts"],
    steps: [
      { title: "Read the cleaning job and the next arrival", team: "ai_agent" },
      { title: "Ask the cleaning partner before promising anything", team: "cleaning" },
      { title: "Answer the same day, also when it is no", team: "guest_comm" },
      { title: "If granted: move the cleaning time with the check-out time", team: "cleaning" },
      { title: "Early check-in: message the guest the moment the cleaner closes the job", team: "ai_agent" },
    ],
    escalation: ["Same-day arrival and departure: they compete, decide together"],
    guestSteps: ["Request received", "Checking the cleaning plan", "Answer given"],
    neverDo: ["Grant a late check-out without moving the cleaning", "Leave a guest waiting without a time"],
    tips: ["Top 7 cleaning takes 3 hours (family flat, dog hair). Sauber & Co: Dario can only start at 12:00 today.", "HOW_WE_WORK §2 is not settled on whether early check-in is free."],
    closeWhen: "Both guests have an answer, the cleaning job time matches.",
    sources: ["HOW_WE_WORK §1, §2", "cleaning_and_repairs.json", "Unit notes Top 7"],
    open: ({ c, res, ru }) => {
      const today = ymd(world.now);
      const all = ru ? reservationsOfUnit(ru.id) : [];
      const leaving = all.find((r: any) => r.departureDate === today);
      const arriving = all.find((r: any) => r.arrivalDate === today);
      const job = world.jobs.find((j: any) => j.unitResourceId === ru?.id && j.scheduledDate === today && j.department === "housekeeping");
      const hours = Number(((ru?.unit.operationalInfo?.notes || "").match(/takes (\d)h/) || [])[1] || 2);
      const start = job ? at(today, job.scheduledTime) : at(today, "11:00");
      const ready = addMin(start, hours * 60);
      c.scope = scopeFor("unit", { unitIds: [ru!.id], reservationIds: [leaving?.resourceId, arriving?.resourceId].filter(Boolean) as string[], label: `${ru?.name} turnover ${dayLabel(world.now)}` });
      c.facts.turnover = { cleanerStart: start, ready, cleaner: job?.assignees?.[0], hours, leaving: leaving?.resourceId, arriving: arriving?.resourceId };
      addTaskTo(c, {
        title: `Confirm with ${job?.assignees?.[0] || "cleaner"} when cleaning starts; report the minute it is finished`,
        team: "cleaning", assignee: job?.assignees?.[0], kind: "clean", due: start, rule: "turnover.cleaner", tags: [`cleaning:${ru?.id}`],
        why: "HOW_WE_WORK §1: ask the cleaning partner before promising anything",
      });
      const isLeaving = res?.resourceId === leaving?.resourceId;
      guestUpdate(c, 2, isLeaving ? `You can stay until ${hhmm(addMin(start, -15))}.` : `Flat ready around ${hhmm(ready)}.`);
      if (isLeaving) {
        return {
          handover: false,
          say: [
            arriving ? `Another family arrives today, so we cannot offer 13:00, sorry. But the cleaner only starts at ${hhmm(start)}, so you can stay until ${hhmm(addMin(start, -15))} at no cost.` : "Yes, a late check-out works. I have moved the cleaning.",
            "Please leave the door closed behind you, the code stops working at check-out.",
          ],
        };
      }
      return {
        handover: false,
        say: [
          leaving ? `I am sorry, the previous guests are still in the flat and the cleaning takes about ${hours} hours. The earliest the flat is ready is around ${hhmm(ready)}.` : `The flat is ready from ${hhmm(ready)}.`,
          isVienna(ru) ? "At the main station there are lockers (3.50 to 5 EUR per 24h) and a staffed luggage service (06:00 to 22:00), so you do not have to carry everything." : "",
          "I will message you the minute the cleaner finishes, so you do not have to wait longer than needed.",
        ].filter(Boolean),
      };
    },
  },

  // ============================================================== SMOKE DETECTOR
  {
    key: "smoke_detector",
    name: "Smoke detector beeping",
    group: "Safety",
    scope: "unit",
    basePriority: "high",
    teams: ["ai_agent", "pm", "guest_comm"],
    detect: /smoke|rauchmelder|beep|piep|détecteur|rilevatore/i,
    description: "A smoke detector beeps or chirps.",
    selfHelp: ["Ei Electronics 10-year detectors: battery cannot be changed. Guest may twist it off the ceiling mount to stop the beep."],
    steps: [
      { title: "Tell the guest they may twist it off the mount (do not remove the battery)", team: "ai_agent" },
      { title: "Replace it before the next guest (law: it must be back on the ceiling)", team: "pm" },
    ],
    escalation: ["Next guest arrives today → urgent"],
    guestSteps: ["Problem received", "Beeping stopped", "Detector replaced"],
    neverDo: ["Leave a flat without a working smoke detector for the next guest"],
    tips: ["Katharina has 2 spare detectors in the Vienna office (Mariahilfer Straße).", "All Hofgarten detectors were installed in 2016, 10-year battery: they are all at end of life now."],
    closeWhen: "New detector installed and tested.",
    sources: ["Knowledge: Hofgarten smoke detectors"],
    open: ({ c, res, ru }) => {
      const next = ru ? nextArrivalAfter(ru.id, world.now - 3600_000, res?.resourceId) : null;
      const dueAt = next && arrivalMs(next) - world.now < 24 * 3600_000 ? arrivalMs(next) - 30 * 60_000 : due(24 * 60);
      if (next && arrivalMs(next) - world.now < 24 * 3600_000) escalate(c, "urgent", `Next guests (${guestName(next)}, with a child) arrive ${when(arrivalMs(next))}`);
      addTaskTo(c, {
        title: `Replace smoke detector in the kids' room (${ru?.name}) with a spare from the Vienna office`,
        detail: "Ei Electronics, 10-year battery, cannot be changed. Katharina has 2 spares in the office (Mariahilfer Straße). Must be installed before the next guests arrive.",
        team: "pm", assignee: "Katharina Gruber", kind: "repair", due: dueAt, rule: "smoke.replace", tags: [`smoke_replace:${ru?.id}`],
        why: "Law: a detector must be on the ceiling; next arrival has a child",
      });
      guestUpdate(c, 1, "You may twist the detector off. We replace it today.");
      return {
        resolvedByAI: false,
        handover: false,
        say: [
          "I am sorry about your night. You can stop the beeping right away: twist the detector off its ceiling mount (counter-clockwise) and put it on a shelf. Please do not try to remove the battery, it is built in.",
          "Our local team brings a new detector today.",
        ],
      };
    },
  },

  // ============================================================== EXTENSION
  {
    key: "extension",
    name: "Guest wants to stay longer",
    group: "Stay changes",
    scope: "reservation",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm", "central_ops", "cleaning", "finops"],
    detect: /stay (one |a )?(more|longer|another)|extend|extension|verlängern|one more week|rester plus/i,
    description: "Guest asks to extend the stay, maybe in another flat.",
    selfHelp: ["Check the calendar of the same flat, then alternatives"],
    steps: [
      { title: "Check availability of the same flat", team: "ai_agent" },
      { title: "Not free: offer alternatives with what the guest needs (desk, wifi)", team: "central_ops" },
      { title: "Accept on the platform, or book by hand", team: "central_ops" },
      { title: "Move / remove the old departure cleaning", team: "cleaning" },
      { title: "Invoice and payment", team: "finops" },
    ],
    escalation: ["Over 30 nights in Austria: contract addendum (ask Katharina)"],
    guestSteps: ["Request received", "Checking availability", "Offer sent", "Extension confirmed"],
    neverDo: ["Promise a price before Central Ops confirmed it", "Forget to move the old departure cleaning"],
    tips: ["Top 3: next guest Laura Bianchi arrives 02.12. Penthouse gets a new Airbnb booking for 29.11–02.12 at 14:20 if nobody holds it.", "Arjun's current booking is still payment 'pending' (direct, invoice to company)."],
    closeWhen: "New dates confirmed, cleaning plan and invoice updated.",
    sources: ["HOW_WE_WORK §3", "reservations.json", "cleaning_and_repairs.json"],
    open: ({ c, res, ru, text }) => {
      const wanted = /7 dec|7\.12|december 7|monday 7/i.test(text || "") ? "2026-12-07" : ymd(at(res.departureDate) + 7 * 86_400_000);
      const sameFree = freeWindows(ru!.id, res.departureDate, wanted, res.resourceId);
      const untilSame = sameFree[0]?.from === res.departureDate ? sameFree[0].to : res.departureDate;
      const rest = untilSame < wanted ? relocationCandidates(ru!.id, untilSame, wanted, res.guest.composition.numberOfGuests, res.resourceId) : [];
      const full = rest.find((x) => x.free);
      c.facts.extension = { wanted, sameUntil: untilSame, alternatives: rest.slice(0, 4) };
      addTaskTo(c, {
        title: `Extend ${ru?.name} ${res.departureDate} → ${untilSame}${untilSame < wanted ? ` and find a flat for ${untilSame} → ${wanted}` : ""}`,
        detail: [
          `Same flat free until ${untilSame}.`,
          untilSame < wanted ? (full ? `Free for the rest: ${full.name} (${full.tier}).` : `No single flat free ${untilSame} → ${wanted}. Free windows: ${rest.filter((x) => x.windows?.length).map((x) => `${x.name}: ${x.windows!.map((w) => `${w.from}→${w.to}`).join(", ")}`).join(" · ") || "none"}.`) : "",
          "Guest needs a proper desk and stable internet.",
        ].join(" "),
        team: "central_ops", assignee: "Felix Brandt", kind: "decide", due: due(120), rule: "ext.book", tags: ["extension"],
        options: [
          { id: "same_only", label: `Extend Top 3 to ${untilSame} only` },
          ...(full ? [{ id: "move", label: `Extend + move to ${full.name}` }] : []),
          { id: "decline", label: "Decline politely" },
        ],
      });
      addTaskTo(c, {
        title: `Move the departure cleaning of ${res.departureDate} to the new departure date`,
        team: "cleaning", assignee: world.jobs.find((j: any) => j.reservationResourceId === res.resourceId)?.assignees?.[0], kind: "update", due: at(res.departureDate, "09:00") - 86_400_000,
        rule: "ext.move_cleaning",
        why: "HOW_WE_WORK §3: the old departure cleaning stays in the plan and a cleaner turns up mid-stay",
      });
      if (res.operationalData?.invoiceTo || res.paymentState !== "paid") {
        addTaskTo(c, {
          title: `Invoice extension to ${res.operationalData?.invoiceTo || "guest"} (current booking: payment ${res.paymentState})`,
          team: "finops", assignee: "Nadia Rossi", kind: "update", due: nextMonday("10:00"), rule: "ext.invoice",
        });
      }
      guestUpdate(c, 1, "Checking availability.");
      return {
        handover: true,
        say: [
          untilSame > res.departureDate ? `Good news: you can stay in your flat until ${new Date(at(untilSame)).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}. After that another guest arrives.` : "Your flat is booked by another guest right after you.",
          untilSame < wanted ? `For the rest of the week we are checking flats with a proper desk and good wifi, and I will confirm today by ${hhmm(due(120))}.` : "",
          "The invoice will again go to your company. Our team confirms the price with the offer.",
        ].filter(Boolean),
        dontSay: ["A price per night before Central Ops confirms it"],
      };
    },
  },

  // ============================================================== WIFI
  {
    key: "wifi",
    name: "Wifi / internet does not work",
    group: "Repairs",
    scope: "reservation",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm", "pm", "technician", "central_ops"],
    detect: /wi-?fi|internet|router|fritz|network|wlan|connexion|connection|online/i,
    description: "No internet in the flat.",
    selfHelp: ["Send the CURRENT wifi name and password (unit profile, not old knowledge)", "Router restart", "Check the provider's outage page", "Phone hotspot, nearby café with wifi"],
    steps: [
      { title: "Resend wifi name and password", team: "ai_agent" },
      { title: "Router in the flat: restart, re-enter the password", team: "ai_agent" },
      { title: "Check for a provider outage", team: "ai_agent" },
      { title: "Repair job (next working day; Monday on weekends)", team: "pm" },
      { title: "Compensation within limits (work guests, 3+ nights = more urgent)", team: "guest_comm" },
    ],
    escalation: ["Work guest with 3+ nights → high"],
    guestSteps: ["Problem received", "Cause found", "Being fixed", "Back online"],
    neverDo: ["Send old router instructions"],
    tips: ["Kanalblick 1.2 got a new FRITZ!Box 5590 Fiber on 15.11 (network KB12-5G). The knowledge entry still describes the old Vodafone Station and network Kanalblick-12. The automatic reply used the old entry."],
    closeWhen: "Guest confirms internet works.",
    sources: ["HOW_WE_WORK §8", "Unit profile wifiDetails", "Knowledge: Kanalblick 1.2 internet"],
    lookups: ({ ru }) => [`Glasfaser Störung ${(ru?.address || "").match(/\d{5}/)?.[0] || ""} Berlin heute`, `café with good wifi near ${ru?.address}`],
    open: ({ c, res, ru, u }) => {
      const work = /remote|work|client|call|meeting/i.test((res?.operationalData?.guestNotes || "") + " " + (u?.summary || "")) || nightsOf(res) >= 3;
      if (work) escalate(c, "high", "Work guest staying 3+ nights (HOW_WE_WORK §8)");
      const conflicts = ru ? unitConflicts(ru.id).filter((x) => x.fact.startsWith("Wifi")) : [];
      c.conflicts.push(...conflicts);
      if (conflicts.length) {
        addTaskTo(c, {
          title: "Update knowledge entry 'Kanalblick 1.2 internet' (still describes the old router)",
          team: "central_ops", assignee: "Felix Brandt", kind: "update", due: due(240), rule: "wifi.fix_knowledge",
          why: "G12: the automatic reply sent the guest steps for a router that is no longer there",
        });
      }
      addTaskTo(c, {
        title: `Repair job: internet ${ru?.name} (fiber light off on the FRITZ!Box)`,
        detail: "If the provider confirms an outage, cancel this job.",
        team: "pm", assignee: pmPerson(ru), kind: "repair", due: nextWorkingDay("09:00"), rule: "wifi.repair", tags: [`wifi_repair:${ru?.id}`],
      });
      compensationTask(c, res, 1, "minor", "Work guest without internet for a morning");
      c.nextGuestUpdateDue = due(30);
      guestUpdate(c, 1, "Checking for a provider outage.");
      return {
        handover: false,
        say: [
          "You are right, sorry for the wrong instructions: the router was replaced two weeks ago and our automatic reply described the old one.",
          ru?.wifi ? `Your network is ${ru.wifi.ssid}, password ${ru.wifi.password}. The 'Kanalblick-12' network is the old one, please ignore it.` : "",
          "If the internet light on the FRITZ!Box stays off after a restart, the fiber line itself is down. I am checking the provider's outage page now.",
          "For your 11:00 call, your phone's hotspot is the fastest backup. I will update you within 30 minutes.",
        ].filter(Boolean),
      };
    },
  },

  // ============================================================== NOISE
  {
    key: "noise",
    name: "Noise complaint / party",
    group: "Neighbours",
    scope: "reservation",
    basePriority: "high",
    teams: ["guest_comm", "pm", "owner", "building_mgmt", "cleaning", "guest_experience"],
    detect: /noise|loud|police|music|party|lärm|laut|bruit|polizei/i,
    description: "Neighbours or building management complain about noise from our guests.",
    selfHelp: ["Quote the house rules, stay polite and firm"],
    steps: [
      { title: "Message the guests the same day: quiet hours, max guests, no visitors after 22:00", team: "guest_comm" },
      { title: "Statement to the building management", team: "pm" },
      { title: "Call the owner (owners talk only to PM)", team: "pm" },
      { title: "Damage check after check-out, claim on the platform", team: "cleaning" },
    ],
    escalation: ["Third complaint in a year → owner gets a formal warning (Abmahnung) risk"],
    guestSteps: ["Message received", "House rules shared", "Done"],
    neverDo: ["Accuse the guest without facts", "Argue about the neighbour"],
    tips: ["Penthouse: max 4 guests, owner does not want visitors after 22:00, terrace closed Nov–Mar but the door is not locked.", "Owner asked in June to remove the 2 Bluetooth speakers. They are still there."],
    closeWhen: "Statement sent, owner informed, damage checked after check-out.",
    sources: ["Email Pichler 28.11 09:41", "Knowledge: Penthouse Top 12", "Hofgarten Hausordnung"],
    open: ({ c, res, ru }) => {
      addTaskTo(c, {
        title: `Message ${guestName(res)} today: quiet hours 22–06, max 4 guests, no visitors after 22:00, terrace closed`,
        team: "guest_comm", kind: "notify", due: at(ymd(world.now), "18:00"), rule: "noise.warn", tags: [`noise_warned:${res?.resourceId}`],
        why: "Without a message the same will happen tonight (third complaint this year)",
      });
      addTaskTo(c, {
        title: "Send statement to Hausverwaltung Pichler (asked by Monday)",
        team: "pm", assignee: "Katharina Gruber", kind: "notify", due: nextMonday("12:00"), rule: "noise.statement",
      });
      addTaskTo(c, {
        title: "Call owner Sabine Reiter: what happened, what we do so it does not repeat",
        team: "pm", assignee: "Katharina Gruber", kind: "call", due: due(240), contact: contactOf("Sabine Reiter"), rule: "noise.owner", tags: ["owner_contacted:hofgarten"],
      });
      addTaskTo(c, {
        title: "After check-out: damage check and photos (terrace, glasses, sofa)",
        team: "cleaning", assignee: "Dario Lukić", kind: "check", due: at(res.departureDate, "11:30"), rule: "noise.damage_check",
      });
      addTaskTo(c, {
        title: "Remove the 2 Bluetooth speakers (owner asked in June)",
        team: "pm", assignee: "Katharina Gruber", kind: "visit", due: nextMonday("16:00"), rule: "noise.speakers",
      });
      guestUpdate(c, 1, "House rules shared.");
      return {
        handover: true,
        say: [
          "Thanks for telling us your side.",
          "This building is strict: quiet hours are 22:00 to 06:00, the booking is for at most 4 people, and visitors are not allowed after 22:00. The terrace is closed in winter.",
          "Please keep it quiet tonight. Another complaint would go to the owner and could mean we have to end the stay.",
        ],
      };
    },
  },

  // ============================================================== PESTS
  {
    key: "pests",
    name: "Bed bugs / pests",
    group: "Safety",
    scope: "unit",
    basePriority: "urgent",
    teams: ["guest_comm", "guest_experience", "pm", "owner", "central_ops", "cleaning", "technician"],
    detect: /bed ?bugs?|bites?|insect|bugs|cockroach|mice|mouse|wanzen|punaise|cimici|chinches/i,
    description: "Bed bugs, cockroaches or mice. The flat cannot be sold until treated.",
    selfHelp: ["Guest does not have to stay", "Practical advice: wash clothes at 60°C, check luggage seams"],
    steps: [
      { title: "Believe the guest, ask for photos, they do not have to stay", team: "guest_comm" },
      { title: "Refund remaining nights, hotel costs per limits", team: "guest_experience" },
      { title: "Block the flat, relocate the next guests (hold first)", team: "central_ops" },
      { title: "Owner first, then pest control (2 visits, 14 days apart)", team: "pm" },
      { title: "No normal cleaning: bag the linen, nothing goes to other flats", team: "cleaning" },
    ],
    escalation: ["Next guest within 48h → urgent relocation"],
    guestSteps: ["Report received", "Refund approved", "Done"],
    neverDo: ["Send in a company before the owner agreed (Stadtbahn)", "Sell the flat again before the second treatment"],
    tips: ["Herr Lechner (owner, lives in top 9) had a bad experience with pest control in 2023 and wants to choose the company himself. Call him before anyone enters.", "Schädlingsfrei Wien: first visit in 2–3 working days, second after 14 days.", "Mateusz Wójcik arrives tomorrow 11:00 (Sunday, the key kiosk is closed). The Penthouse is free from 29.11 until a new Airbnb booking may land at 14:20."],
    closeWhen: "Guest refunded, flat treated twice, next guests moved.",
    sources: ["Not in HOW_WE_WORK: written with mentors' practice", "Knowledge: Stadtbahn owner", "people.json Schädlingsfrei Wien"],
    open: ({ c, res, ru }) => {
      addFlag(c, "unit_blocked");
      c.facts.blockedFrom = ymd(world.now);
      c.facts.blockedTo = ymd(world.now + 16 * 86_400_000);
      addTaskTo(c, {
        title: "Call owner Herr Lechner (top 9) BEFORE anyone enters the flat",
        detail: "He wants to choose the pest control company himself (bad experience 2023). Mattress and linen are his. Phone " + contactOf("Herbert Lechner"),
        team: "pm", assignee: "Katharina Gruber", kind: "call", due: due(60), contact: contactOf("Herbert Lechner"), rule: "pests.owner", tags: ["owner_contacted:stadtbahn"],
        why: "Owner rule for Stadtbahn Studio (knowledge entry)",
      });
      addTaskTo(c, {
        title: "Book pest control after the owner agreed (2 visits, 14 days apart)",
        team: "pm", assignee: "Katharina Gruber", kind: "call", due: nextMonday("10:00"), contact: contactOf("Schädlingsfrei Wien"), rule: "pests.book", tags: ["call:pest_control"],
        status: "blocked", blockedReason: "Waiting for owner OK",
      });
      addTaskTo(c, {
        title: "Departure clean 29.11: NO normal clean. Bag linen, nothing goes to other flats",
        team: "cleaning", assignee: "Dario Lukić", kind: "clean", due: at(ymd(world.now + 86_400_000), "10:30"), rule: "pests.cleaning",
        why: "Bed bugs spread through linen and the cleaner's bag",
      });
      // relocate every upcoming guest of the blocked flat
      const upcoming = reservationsOfUnit(ru!.id).filter((r: any) => r.resourceId !== res?.resourceId && r.arrivalDate >= ymd(world.now) && r.arrivalDate < c.facts.blockedTo);
      const later = upcoming.filter((r: any) => at(r.arrivalDate) - world.now > 7 * 86_400_000);
      addTaskTo(c, {
        title: `Block ${ru?.name} in all channels until ${c.facts.blockedTo} (after the 2nd treatment)`,
        detail: later.length ? `Later stays to move once the treatment dates are fixed: ${later.map((r: any) => describeRes(r)).join("; ")}` : "No later stays affected.",
        team: "central_ops", assignee: "Felix Brandt", kind: "listing", due: due(60), rule: "pests.block",
        why: "A flat with bed bugs is not sold until treated twice",
      });
      for (const r of upcoming.filter((r: any) => !later.includes(r))) {
        if (!c.scope.reservationIds.includes(r.resourceId)) c.scope.reservationIds.push(r.resourceId);
        const best = bestRelocation(ru!.id, r.arrivalDate, r.departureDate, r.guest.composition.numberOfGuests, r.resourceId);
        addTaskTo(c, {
          title: `Hold ${best ? best.name : "a replacement"} for ${guestName(r)} (${r.arrivalDate} → ${r.departureDate}), then tell the guest`,
          detail: best ? `${best.tier}. Hold it in the calendar BEFORE writing to the guest (HOW_WE_WORK §10.4).` : "No Arbio flat free. Partner hotel or free cancellation.",
          team: "central_ops", assignee: "Felix Brandt", kind: "relocate",
          due: Math.min(arrivalMs(r) - 18 * 3600_000, due(240)), rule: `pests.relocate:${r.resourceId}`,
          tags: [`relocate:${r.resourceId}`, best ? `hold:${best.unitId}:${r.arrivalDate}:${r.departureDate}` : "no_flat"],
          why: "Flat blocked until treated (rule G13)",
        });
      }
      compensationTask(c, res, 1, "unusable", "Bed bugs, guest left for a hotel", 148);
      guestUpdate(c, 1, "Your last night will be refunded.");
      return {
        handover: true,
        say: [
          "I am so sorry. You do not have to sleep there again, and we will refund your last night.",
          "About the hotel: our Guest Experience team confirms the reimbursement. Please keep the receipt and send it to us.",
          "Two things that help: wash the clothes you wore at 60°C, and check the seams of your suitcase before you unpack at the hotel.",
          "You can leave the keys on the table. We will take care of the flat.",
        ],
        dontSay: ["Doubt about the bites", "A hotel amount we cannot approve on our own"],
      };
    },
  },

  // ============================================================== COMPENSATION / OLD PROMISE
  {
    key: "compensation",
    name: "Compensation claim / broken promise",
    group: "Money",
    scope: "reservation",
    basePriority: "high",
    teams: ["guest_comm", "guest_experience", "finops"],
    detect: /compensation|refund|money back|geld zurück|remboursement|rimborso|% back|percent back|something back|review/i,
    description: "Guest asks for money back, often after the stay, sometimes with a review threat.",
    selfHelp: ["Look up the full history: what happened, how long, what was promised"],
    steps: [
      { title: "Read the history: severity × duration, what we promised", team: "ai_agent" },
      { title: "Offer within GC limits, or ask Guest Experience", team: "guest_comm" },
      { title: "Same amount with or without a review threat", team: "guest_comm" },
      { title: "Find why a promise was not kept", team: "guest_experience" },
    ],
    escalation: ["Above GC limit → Guest Experience", "Very large → senior + Finance"],
    guestSteps: ["Request received", "Being reviewed", "Offer sent"],
    neverDo: ["Raise the amount because of a review threat", "Promise an amount above your limit"],
    tips: ["Owen's stay 10.–14.11: one night without heating (F.28), technician next noon. Tomás promised on 12.11 that Guest Experience would get in touch. Nobody did.", "Today is the last day for his Airbnb review."],
    closeWhen: "Guest got an answer and the money was paid.",
    sources: ["HOW_WE_WORK rules", "conversations.json"],
    open: ({ c, res }) => {
      const promise = (convOf(res)?.messages || []).find((m: any) => !m.isIncoming && !m.isAutomation && /get in touch|contact you|gesture|will come back/i.test(m.body));
      if (promise) {
        c.facts.promise = { by: promise.sentBy, at: promise.date, text: promise.body };
        addFlag(c, "broken_promise");
        timeline(c, { actor: "Baton", kind: "note", text: `Found the promise: ${promise.sentBy} on ${promise.date.slice(0, 10)}: "${promise.body.slice(0, 120)}"` });
      }
      if (/review/i.test(convOf(res)?.messages?.slice(-2).map((m: any) => m.body).join(" ") || "")) addFlag(c, "review_risk");
      compensationTask(c, res, 1, "major", "One night without heating + waiting for the technician until noon", Math.round((res?.pricing?.nightlyRate || 100) * 0.25));
      const t = tasksOf(c.id).find((x) => x.rule === "G1.compensation");
      if (t) setTask(t, { due: due(120), team: "guest_comm", title: `${t.title} · reply to the guest today (review deadline)` }, "Baton", "Review deadline today: GC answers within its limits now, GX can add more Monday");
      addTaskTo(c, {
        title: "Find out why the promised follow-up from 12.11 never happened",
        detail: "Promise made in chat but no task created → nobody owned it. Baton creates a task for every promise now.",
        team: "guest_experience", assignee: "Priya Menon", kind: "check", due: nextMonday("10:00"), rule: "comp.root_cause",
      });
      guestUpdate(c, 1, "A colleague answers you today.");
      return {
        handover: true,
        say: [
          promise ? "You are right, and I am sorry: we promised to get in touch and we did not. That is on us." : "Thank you for telling us, and I am sorry for the trouble.",
          `A colleague will answer you today with an offer, by ${hhmm(due(120))} at the latest.`,
        ],
        dontSay: ["Any amount", "Anything about the review"],
      };
    },
  },

  // ============================================================== PETS
  {
    key: "pets",
    name: "Pet request",
    group: "Requests",
    scope: "reservation",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm", "central_ops", "finops"],
    detect: /\bdog|hund|\bcat\b|katze|pet\b|haustier|chien|cane\b|perro/i,
    description: "Guest asks to bring a pet.",
    selfHelp: ["Check unit maxPets and building / owner rules"],
    steps: [
      { title: "Read maxPetsAllowed and house rules (building may forbid it even if the unit allows)", team: "ai_agent" },
      { title: "Allowed: pet fee via payment link before arrival", team: "guest_comm" },
      { title: "Not allowed but the listing said otherwise: free cancellation, fix the listing", team: "central_ops" },
    ],
    escalation: [],
    guestSteps: ["Question received", "Answer given"],
    neverDo: ["Allow a pet the owner's lease forbids"],
    tips: ["Lindenhof: no pets in the whole building (owner's lease). Booking.com showed 'pets on request' → listing is wrong."],
    closeWhen: "Guest answered, listing fixed.",
    sources: ["Unit notes", "Knowledge: Lindenhof house manual", "Knowledge: Top 7 dog and baby cot"],
    open: ({ c, res, ru }) => {
      const allowed = (ru?.maxPets ?? 0) > 0;
      if (!allowed) {
        addTaskTo(c, {
          title: `Fix ${res?.channelName} listing: ${ru?.propertyName} does not allow pets (listing says 'pets on request')`,
          team: "central_ops", assignee: "Felix Brandt", kind: "listing", due: due(240), rule: "pets.listing",
          why: "G12: the listing promised something the owner's lease forbids",
        });
      }
      guestUpdate(c, 1, allowed ? "Dog allowed, pet fee link coming." : "Answer given.");
      return {
        resolvedByAI: true,
        handover: false,
        say: allowed
          ? ["Yes, one dog is welcome. The pet fee is 40 EUR, we send you a payment link before arrival. A bowl and a blanket are in the storage room."]
          : [
              "I am sorry: pets are not allowed anywhere in this building, it is a rule in the owner's lease.",
              "The listing should not have said 'pets on request'. That is our mistake, so if this does not work for you, you can cancel free of charge and get a full refund. Just tell me.",
            ],
      };
    },
  },

  // ============================================================== ITEMS (cot, high chair) + general requests
  {
    key: "item_request",
    name: "Request for an item (baby cot, high chair, ...)",
    group: "Requests",
    scope: "reservation",
    basePriority: "low",
    teams: ["ai_agent", "guest_comm", "cleaning", "pm"],
    detect: /\bcot\b|crib|high ?chair|seggiolone|lettino|culla|babybett|hochstuhl|iron\b|extra (pillow|blanket)/i,
    description: "Guest asks for an item that may or may not be in the flat or building.",
    selfHelp: ["Check the flat's equipment, then the same building's storage"],
    steps: [
      { title: "Check the flat, then the building (other flats' storage)", team: "ai_agent" },
      { title: "Job for the cleaning partner to bring and set it up", team: "cleaning" },
      { title: "Not in the building: buy or borrow (PM)", team: "pm" },
    ],
    escalation: ["Essential item missing that should be there → Guest Experience (weekdays) / GC (weekends)"],
    guestSteps: ["Request received", "Arranged", "Ready in the flat"],
    neverDo: ["Promise an item before the job exists"],
    tips: ["Hofgarten Top 7 has a baby cot in its storage room. Top 3 has none."],
    closeWhen: "Item is in the flat before arrival.",
    sources: ["HOW_WE_WORK §5", "equipmentAndAmenities"],
    open: ({ c, res, ru, text }) => {
      const say: string[] = [];
      const wantsCot = /cot|crib|lettino|culla|babybett/i.test(text || c.facts.history || "");
      const wantsChair = /high ?chair|seggiolone|hochstuhl/i.test(text || c.facts.history || "");
      const wantsParking = /park|auto|car/i.test(text || c.facts.history || "");
      const bld = buildingOf(ru?.unit)?.resourceId;
      const donor = world.units.find((u: any) => buildingOf(u)?.resourceId === bld && u.equipmentAndAmenities.some((e: any) => /cot/i.test(e.name)));
      if (wantsCot) {
        const own = ru?.equipment.find((e: any) => /cot/i.test(e.name));
        addTaskTo(c, {
          title: own ? `Set up the baby cot in ${ru?.name}` : `Bring the baby cot from ${donor?.profile?.name ?? "storage"} to ${ru?.name} and set it up`,
          detail: `Before ${guestName(res)} arrives ${res.arrivalDate} (late, ~22:30).`,
          team: "cleaning", assignee: cleaningPartnerFor(ru?.unit), kind: "deliver", due: at(res.arrivalDate, "14:00"), rule: "item.cot",
        });
        say.push("A travel cot will be set up in the flat before you arrive.");
      }
      if (wantsChair) {
        addTaskTo(c, {
          title: `Get a high chair for ${ru?.name} (none in the building)`,
          team: "pm", assignee: pmPerson(ru), kind: "deliver", due: at(res.arrivalDate, "12:00"), rule: "item.chair",
        });
        say.push("We do not have a high chair in the building yet, our local team is getting one and I will confirm.");
      }
      if (wantsParking) say.push(ru?.parking?.instructions ? `Parking: ${ru.parking.instructions}` : "There is no parking at the building. The closest public garage is a short walk, I will send you the address.");
      say.push("Arriving late is no problem: check-in is with your personal code, at any time.");
      guestUpdate(c, 1, "Arranged.");
      return { handover: false, say };
    },
  },

  // ============================================================== UNCLEAR: the AI is not sure, a person decides
  {
    key: "unclear",
    name: "Unclear request (AI not sure, a person decides)",
    group: "Requests",
    scope: "reservation",
    basePriority: "medium",
    teams: ["ai_agent", "guest_comm"],
    description: "The triage's calibrated confidence is too low to pick a playbook. The AI does not guess.",
    selfHelp: ["Acknowledge, give a time, hand over with the model's top guesses"],
    steps: [
      { title: "Gemini Decision 1 confidence below the threshold: no playbook is started", team: "ai_agent" },
      { title: "Guest gets an honest holding answer with a time", team: "ai_agent" },
      { title: "Colleague reads, picks the playbook, answers", team: "guest_comm" },
    ],
    escalation: ["Danger or health signal above 50% → urgent regardless of confidence"],
    guestSteps: ["Message received", "A colleague is on it", "Answered"],
    neverDo: ["Guess a playbook and make promises from it"],
    tips: ["The copilot shows the model's top guesses and their probabilities."],
    closeWhen: "A colleague answered and, if needed, started the right playbook.",
    sources: ["Baton addition: calibrated hand-over"],
    open: ({ c, u }) => {
      const guesses = (u?.alternatives || []).map((a) => `${a.type} ${Math.round(a.p * 100)}%`).join(", ");
      if ((u?.signals?.danger ?? 0) > 0.5 || (u?.signals?.health ?? 0) > 0.5) escalate(c, "urgent", "Danger or health signal while the request is unclear");
      addTaskTo(c, {
        title: "Read and decide: the AI was not sure what this is",
        detail: `Gemini Decision 1 top guesses: ${guesses || "-"}. Pick the playbook and answer the guest.`,
        team: "guest_comm", kind: "decide", due: due(30), rule: "unclear.decide",
        why: `Confidence ${Math.round((u?.confidence ?? 0) * 100)}% is below the hand-over threshold`,
      });
      guestUpdate(c, 1, "A colleague is reading your message.");
      return {
        handover: true,
        say: [`Thank you for your message. I want to get this right, so a colleague is looking at it now and will answer you by ${hhmm(due(30))}.`],
      };
    },
  },

  // ============================================================== LUGGAGE / GENERAL INFO (AI only)
  {
    key: "info",
    name: "Question the AI answers alone",
    group: "Requests",
    scope: "reservation",
    basePriority: "low",
    teams: ["ai_agent"],
    detect: /luggage|bags|gepäck|bagagli|shop|supermarket|pharmacy|apotheke|open on sunday|where is|how do i|how do we get the keys/i,
    description: "Questions answered from unit data and knowledge entries.",
    selfHelp: ["Unit data, knowledge marked AI eligible, city notes"],
    steps: [{ title: "Answer from data, say when unsure, hand over with a brief", team: "ai_agent" }],
    escalation: ["Unsure → hand over with the question and what was checked"],
    guestSteps: ["Question received", "Answered"],
    neverDo: ["Guess"],
    tips: [],
    closeWhen: "Answered.",
    sources: ["knowledge.json", "units.json"],
  },
];

// ---------------------------------------------------------------- shared decision: relocation
export function relocationDecision(c: Case, res: any, ru: any, reason: string) {
  if (!res || !ru) return;
  const from = ymd(world.now) > res.arrivalDate ? ymd(world.now) : res.arrivalDate;
  const cands = relocationCandidates(ru.id, from, res.departureDate, res.guest?.composition?.numberOfGuests || 2, res.resourceId);
  const best = cands.find((x) => x.free);
  c.facts.relocation = { from, to: res.departureDate, best: best || null, candidates: cands.slice(0, 5) };
  addTaskTo(c, {
    title: best ? `Hold ${best.name} (${best.tier}) for ${guestName(res)} ${from} → ${res.departureDate}` : `No Arbio flat free for ${res.guest?.composition?.numberOfGuests} guests ${from} → ${res.departureDate}: decide hotel / cancel nights`,
    detail: `${reason}. Search order: same building → same property → city, same size. ${cands.slice(0, 4).map((x) => `${x.name}: ${x.why}`).join(" · ")}`,
    team: best ? "central_ops" : "pm",
    assignee: best ? "Felix Brandt" : onCallPm(ru.unit),
    kind: "decide",
    due: addMin(world.now, 60),
    rule: "relocate.decide",
    tags: [`relocation:${res.resourceId}`],
    options: best
      ? [{ id: "move", label: `Move to ${best.name}` }, { id: "hotel", label: "Hotel tonight (we pay)" }, { id: "stay", label: "Stay + heaters + compensation" }]
      : [{ id: "hotel", label: "Hotel at our cost, refund remaining nights" }, { id: "cancel", label: "Free cancellation of remaining nights" }, { id: "stay", label: "Stay + mitigation + compensation" }],
    why: "HOW_WE_WORK §10: a move must be held before the guest hears about it",
  });
}

/** Reactions every playbook shares: a decision creates the work that follows from it; a fixed case closes itself. */
export function genericTaskReaction(c: Case, t: Task) {
  if (t.rule === "relocate.decide" && t.chosen && t.status === "done" && !c.facts[`outcome:${t.id}`]) {
    c.facts[`outcome:${t.id}`] = true;
    const res = resById(c.primaryReservationId);
    const ru = resolveUnit(c.scope.unitIds[0]);
    const best = c.facts.relocation?.best;
    if (t.chosen === "move" && best) {
      addTaskTo(c, { title: `Move ${guestName(res)} to ${best.name}, send new check-in details by hand`, detail: "A booking moved by hand can stop the automatic messages (HOW_WE_WORK §10).", team: "central_ops", assignee: "Felix Brandt", kind: "relocate", due: due(60), rule: "relocate.move", why: "Decision: move" });
      addTaskTo(c, { title: `Fix cleanings of both flats after the move`, team: "cleaning", assignee: cleaningPartnerFor(ru?.unit), kind: "update", due: due(240), rule: "relocate.cleaning" });
      c.facts.relocationOutcome = `We are moving you to ${best.name}. A colleague sends you the new address and codes within the hour.`;
      guestUpdate(c, Math.min(2, (c.guest?.steps.length || 3) - 1), `Moving you to ${best.name}. Details within the hour.`);
    } else if (t.chosen === "hotel") {
      addTaskTo(c, { title: `Book a hotel room tonight near ${ru?.address} for ${guestName(res)} (${res?.guest?.composition?.numberOfGuests} guests${hasKids(res) ? ", family room, cot" : ""}), at our cost`, detail: "Use the copilot look-up for family hotels nearby. Send the guest the address and confirmation.", team: "guest_comm", kind: "relocate", due: due(60), rule: "relocate.hotel", why: "Decision: hotel tonight" });
      addTaskTo(c, { title: "Refund the nights the guest does not use", team: "finops", assignee: "Nadia Rossi", kind: "refund", due: nextMonday("10:00"), rule: "relocate.refund" });
      c.facts.relocationOutcome = "We will book a hotel room for you tonight, at our cost. A colleague sends you the hotel and the booking within the hour. The nights you do not use in the flat will be refunded.";
      guestUpdate(c, Math.min(2, (c.guest?.steps.length || 3) - 1), "Hotel tonight at our cost. Details within the hour.");
    } else if (t.chosen === "cancel") {
      addTaskTo(c, { title: `Cancel remaining nights free of charge and refund (${guestName(res)})`, team: "central_ops", assignee: "Felix Brandt", kind: "refund", due: due(120), rule: "relocate.cancel" });
      c.facts.relocationOutcome = "You can cancel the remaining nights free of charge and get them refunded. A colleague confirms it within two hours.";
      guestUpdate(c, Math.min(2, (c.guest?.steps.length || 3) - 1), "Free cancellation of the remaining nights.");
    } else if (t.chosen === "stay") {
      addTaskTo(c, { title: "Bring extra heaters / dehumidifier and check on the family tonight", team: "pm", assignee: onCallPm(ru?.unit), kind: "deliver", due: due(90), rule: "relocate.stay" });
      c.facts.relocationOutcome = "You stay in the flat tonight. We bring extra heaters within 90 minutes and compensate you for the trouble.";
    }
    timeline(c, { actor: "Baton", kind: "note", text: `Decision "${t.options?.find((o) => o.id === t.chosen)?.label}" → follow-up work created`, why: "A decision is not the end of a task: it creates the next ones" });
  }
  const nothingLeft = !tasksOf(c.id).some((x) => ["todo", "in_progress", "blocked"].includes(x.status));
  // a fixed case closes itself once nothing is left to do (G4: fix confirmed + guest told)
  if (c.status === "fixed" && nothingLeft) {
    setStatus(c, "closed", "Baton", "Fix confirmed, guest told, no open work left (G4)");
  }
  // internal cases (radar, no guest to confirm) close when every work order is done
  if (!c.guest && nothingLeft && ["open", "in_progress"].includes(c.status) && t.status === "done") {
    setStatus(c, "closed", "Baton", "All work orders done, no guest waiting on this case");
  }
}

function convOf(res: any) {
  return world.conversations.find((c: any) => c.reservationResourceId === res?.resourceId);
}

export const PB: Record<string, PlaybookDef> = Object.fromEntries(PLAYBOOKS.map((p) => [p.key, p]));
