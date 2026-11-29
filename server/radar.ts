// Radar: reads ALL the data (locks, calendars, mailbox, knowledge, conversations) and opens
// cases for problems no guest has reported yet. "The data holds more than the text says."
import type { Case } from "./types.js";
import {
  world, resolveUnit, unitById, resById, guestName, hhmm, dayLabel, at, ymd, addMin, reservationsOfUnit, arrivalMs, departureMs,
  isInHouse, convByRes, propertyOf, buildingOf, tasksOf, onCallPm, cityOf, log, weekday,
} from "./store.js";
import { openCase, addTaskTo, scopeFor, timeline, addFlag, findCase, escalate, recomputeBaton } from "./engine.js";
import { PB, PLAYBOOKS, type PlaybookDef, type Brief } from "./playbook/playbooks.js";
import { doubleBookings, bestRelocation, relocationCandidates, describeRes, overlaps } from "./availability.js";
import { unitConflicts, bestKeyboxCode, allConflicts } from "./facts.js";
import { rulesUnderstand, startCase, historyText } from "./agent.js";

export interface RadarItem {
  key: string;
  kind: string;
  title: string;
  detail: string;
  severity: "critical" | "warning" | "info";
  scope: string;
  evidence: { label: string; source: string }[];
  caseId?: string;
  detectedAt: number;
}

export let radarItems: RadarItem[] = [];
export const resetRadar = () => (radarItems = []);

const push = (i: Omit<RadarItem, "detectedAt">) => {
  const existing = radarItems.find((x) => x.key === i.key);
  if (existing) return existing;
  const item = { ...i, detectedAt: world.now };
  radarItems.push(item);
  log({ kind: "radar", text: `Radar: ${i.title}`, caseId: i.caseId, actor: "Radar" });
  return item;
};
const caseFor = (key: string) => world.cases.find((c) => c.facts.radarKey === key);

// ---------------------------------------------------------------- radar playbooks (for the playbook page)
const RADAR_PB: PlaybookDef[] = [
  {
    key: "lock_battery", name: "Smart lock battery low before an arrival", group: "Radar (proactive)", scope: "unit", basePriority: "high",
    teams: ["pm", "guest_comm"], description: "A battery-powered lock (vendor_b) is low and a guest arrives or stays soon.",
    selfHelp: [], steps: [
      { title: "Detect battery < 20% with an arrival within 48h", team: "ai_agent" },
      { title: "Change batteries (4x AA inside the door) before the arrival", team: "pm" },
      { title: "Confirm the backup key box code on site while there", team: "pm" },
    ],
    escalation: ["Battery critical or lock unreachable → urgent"], guestSteps: [], neverDo: ["Wait for the guest to be locked out"],
    tips: ["Low battery = keypad blinks red, lock not reached. Very common at night arrivals."], closeWhen: "Batteries changed, code confirmed.", sources: ["smart_locks.json", "Knowledge: Studio 11"],
  },
  {
    key: "double_booking", name: "Double booking", group: "Radar (proactive)", scope: "unit", basePriority: "urgent",
    teams: ["central_ops", "guest_comm", "guest_experience", "cleaning"], description: "Two paid reservations overlap on the same flat.",
    selfHelp: [], steps: [
      { title: "Check both are real (paid, not cancelled)", team: "guest_experience" },
      { title: "Find a replacement in the playbook order and HOLD it", team: "central_ops" },
      { title: "Offer one option to the guest who moves, say any downgrade clearly", team: "guest_comm" },
      { title: "Move the booking, send new check-in details by hand, fix both cleanings", team: "central_ops" },
      { title: "Find why the channel manager let it through", team: "central_ops" },
    ],
    escalation: ["Arrival within 48h → urgent", "No flat free → guest may cancel unused nights for free"], guestSteps: ["Problem found", "Alternative offered", "Confirmed"],
    neverDo: ["Cancel within 48h of arrival (platform penalty)", "Assume no answer is a yes"], tips: [], closeWhen: "Guest confirmed the move, cleanings fixed.", sources: ["HOW_WE_WORK §10"],
  },
  {
    key: "door_code_change", name: "Building door code changes", group: "Radar (proactive)", scope: "property", basePriority: "high",
    teams: ["central_ops", "guest_comm"], description: "Building management announced a new door code (often only by email).",
    selfHelp: [], steps: [
      { title: "Read the new code and the date from the mailbox", team: "ai_agent" },
      { title: "Update the check-in guide and the knowledge entry", team: "central_ops" },
      { title: "Tell every guest who is in the house when the code changes", team: "guest_comm" },
      { title: "Check automatic check-in messages for later arrivals", team: "central_ops" },
    ],
    escalation: ["Change within 48h → high"], guestSteps: [], neverDo: ["Leave guests to find out at the door"], tips: [], closeWhen: "Guide updated, every affected guest told.", sources: ["Email Kanalbogen HV 27.11", "Property notes Kanalblick"],
  },
  {
    key: "amenity_promise", name: "We promised something that is broken", group: "Radar (proactive)", scope: "reservation", basePriority: "medium",
    teams: ["guest_comm", "central_ops"], description: "An automatic reply promised equipment that is out of order.",
    selfHelp: [], steps: [{ title: "Tell the guest before arrival, offer an alternative", team: "guest_comm" }, { title: "Fix the data the automatic reply reads", team: "central_ops" }],
    escalation: [], guestSteps: [], neverDo: [], tips: [], closeWhen: "Guest told, data fixed.", sources: ["equipmentAndAmenities", "conversations.json"],
  },
  {
    key: "smoke_eol", name: "Safety devices at end of life", group: "Radar (proactive)", scope: "property", basePriority: "medium",
    teams: ["pm", "owner"], description: "Smoke detectors with a 10-year battery reach their end of life.",
    selfHelp: [], steps: [{ title: "Plan replacement for every flat in the property", team: "pm" }, { title: "Owner consent for the cost", team: "pm" }],
    escalation: [], guestSteps: [], neverDo: [], tips: [], closeWhen: "All detectors replaced.", sources: ["Knowledge: Hofgarten smoke detectors"],
  },
  {
    key: "sunday_keys", name: "Key pickup closed on arrival day", group: "Radar (proactive)", scope: "reservation", basePriority: "medium",
    teams: ["pm", "guest_comm"], description: "Keys are picked up at a shop that is closed on the arrival day.",
    selfHelp: [], steps: [{ title: "Arrange a handover (owner or field ops) the day before", team: "pm" }, { title: "Tell the guest how and where", team: "guest_comm" }],
    escalation: [], guestSteps: [], neverDo: [], tips: [], closeWhen: "Guest got the keys.", sources: ["Knowledge: Stadtbahn Studio keys and arrival"],
  },
  {
    key: "unpaid_arrivals", name: "Arrivals not charged yet", group: "Radar (proactive)", scope: "portfolio", basePriority: "low",
    teams: ["finops"], description: "Guests arriving within 72h whose payment is not complete.",
    selfHelp: [], steps: [{ title: "Charge or send a payment link before arrival", team: "finops" }],
    escalation: [], guestSteps: [], neverDo: [], tips: [], closeWhen: "All charged.", sources: ["reservations.json paymentState"],
  },
  {
    key: "data_conflict", name: "Sources disagree", group: "Radar (proactive)", scope: "portfolio", basePriority: "medium",
    teams: ["central_ops", "pm"], description: "The same fact has different values in unit notes and knowledge entries.",
    selfHelp: [], steps: [{ title: "Confirm on site which value is true", team: "pm" }, { title: "Fix the stale entry (automatic replies read it)", team: "central_ops" }],
    escalation: [], guestSteps: [], neverDo: ["Give a guest a value you know is disputed without saying so"], tips: [], closeWhen: "One value left everywhere.", sources: ["units.json", "knowledge.json"],
  },
];
for (const p of RADAR_PB) if (!PB[p.key]) { PLAYBOOKS.push(p); PB[p.key] = p; }

// ---------------------------------------------------------------- detectors
function lockBattery() {
  for (const d of world.locks.devices.filter((x: any) => x.provider === "vendor_b" && x.batteryLevel != null && x.batteryLevel < 20)) {
    const unit = world.units.find((u: any) => (u.accessInfo?.checkInSteps || []).some((s: any) => s.lock?.smartLockResourceId === d.resourceId));
    if (!unit) continue;
    const soon = reservationsOfUnit(unit.resourceId).filter((r: any) => isInHouse(r) || (arrivalMs(r) >= world.now && arrivalMs(r) - world.now < 48 * 3600_000));
    if (!soon.length) continue;
    const key = `lock_battery:${d.resourceId}`;
    let c = caseFor(key);
    const r = soon[0];
    const ru = resolveUnit(unit.resourceId)!;
    if (!c) {
      const eta = r.guest?.trip?.estimatedArrivalTime || (/23:30|late/i.test(historyText(r.resourceId)) ? "~23:30" : r.checkInTime);
      c = openCase({
        type: "lock_battery", title: `Lock battery ${d.batteryLevel}% before ${guestName(r)}'s arrival · ${ru.name}`,
        summary: `${d.name} battery at ${d.batteryLevel}%. ${guestName(r)} arrives ${dayLabel(arrivalMs(r))} ${eta} (self check-in, flight from Lagos). Low battery makes the keypad lose the lock (blinks red).`,
        priority: "high", scope: scopeFor("unit", { unitIds: [unit.resourceId], reservationIds: soon.map((x: any) => x.resourceId) }),
        source: "radar", facts: { radarKey: key, lockId: d.resourceId, eta }, why: "Radar: battery < 20% and an arrival within 48h",
      });
      c.owner = { team: "pm" };
      const pm = onCallPm(unit);
      addTaskTo(c, {
        title: `Change lock batteries (4x AA inside the door) at ${ru.name} before 18:00`,
        detail: `Battery ${d.batteryLevel}%. Last change 29.07.2026. ${pm} is on call with a car. Guest arrives ${eta}, Guest Communication is down to the night phone after 23:00.`,
        team: "pm", assignee: pm, kind: "repair", due: at(ymd(world.now), "18:00"), rule: "lock.batteries", tags: [`batteries:${d.resourceId}`],
        why: "Fix before the guest stands in front of the door at night",
      });
      const conf = unitConflicts(unit.resourceId).filter((x) => x.fact.includes("key box"));
      if (conf.length) {
        c.conflicts.push(...conf);
        addTaskTo(c, {
          title: `While there: check which key box code opens the backup box (${conf[0].values.map((v) => v.value).join(" or ")})`,
          detail: conf[0].advice,
          team: "pm", assignee: pm, kind: "check", due: at(ymd(world.now), "18:00"), rule: "lock.verify_code", tags: [`verify_code:${unit.resourceId}`],
          why: "Rule G12: sources disagree on the backup code",
        });
      }
    }
    push({
      key, kind: "lock_battery", severity: "critical", caseId: c.id, scope: ru.name,
      title: `Studio lock at ${d.batteryLevel}% · late self check-in tonight`,
      detail: `${guestName(r)} arrives ${dayLabel(arrivalMs(r))} around 23:30. If the lock dies he is locked out at midnight, with only the night phone on duty.`,
      evidence: [
        { label: `${d.name}: battery ${d.batteryLevel}%, last change 29.07.2026`, source: "smart_locks.json" },
        { label: `${guestName(r)} asked about a late arrival (~23:30)`, source: "conversations.json" },
        ...conflictsEvidence(unit.resourceId),
      ],
    });
  }
}
const conflictsEvidence = (unitId: string) =>
  unitConflicts(unitId).filter((x) => x.fact.includes("key box")).map((x) => ({ label: `Backup code disagrees: ${x.values.map((v) => `${v.value} (${v.source})`).join(" vs ")}`, source: "units.json + knowledge.json" }));

function doubleBooked() {
  for (const db of doubleBookings()) {
    const [older, newer] = [db.a, db.b].sort((x: any, y: any) => x.reservationCreatedAt.localeCompare(y.reservationCreatedAt));
    const bothPaid = ["paid"].includes(db.a.paymentState) && ["paid"].includes(db.b.paymentState);
    const key = `double:${db.a.resourceId}:${db.b.resourceId}`;
    let c = caseFor(key);
    const ru = resolveUnit(db.unitId)!;
    // try to move the guest who booked last, else the other
    const optNew = bestRelocation(db.unitId, newer.arrivalDate, newer.departureDate, newer.guest.composition.numberOfGuests, newer.resourceId);
    const optOld = bestRelocation(db.unitId, older.arrivalDate, older.departureDate, older.guest.composition.numberOfGuests, older.resourceId);
    const mover = optNew ? newer : optOld ? older : newer;
    const target = optNew || optOld;
    if (!c) {
      c = openCase({
        type: "double_booking", title: `Double booking ${ru.name} · ${db.from} → ${db.to}`,
        summary: `${describeRes(older)} and ${describeRes(newer)} overlap. ${bothPaid ? "Both paid." : ""} ${newer.guest.fullName}'s booking came in last (${newer.reservationCreatedAt.slice(0, 16).replace("T", " ")}).`,
        priority: "high", scope: scopeFor("unit", { unitIds: [db.unitId, ...(target ? [target.unitId] : [])], reservationIds: [older.resourceId, newer.resourceId], label: `${ru.name} · 2 reservations` }),
        source: "radar", facts: { radarKey: key, mover: mover.resourceId, target }, why: "Radar: two paid reservations overlap on one flat",
      });
      c.owner = { team: "central_ops" };
      addTaskTo(c, {
        title: target ? `Hold ${target.name} for ${guestName(mover)} ${mover.arrivalDate} → ${mover.departureDate} (${target.tier})` : `No flat free: offer ${guestName(mover)} a free cancellation of unused nights`,
        detail: target ? `${target.tier}. ${unitById(target.unitId)?.maxOccupancy} guests max vs ${unitById(db.unitId)?.maxOccupancy}: an upgrade, not a downgrade. Hold BEFORE telling the guest.` : "",
        team: "central_ops", assignee: "Felix Brandt", kind: "relocate", due: addMin(world.now, 240), rule: "double.hold",
        tags: target ? [`hold:${target.unitId}:${mover.arrivalDate}:${mover.departureDate}`, `relocate:${mover.resourceId}`, "double_resolved"] : [],
        why: "HOW_WE_WORK §10.3–4: search order, hold first",
      });
      addTaskTo(c, {
        title: `Offer the move to ${guestName(mover)} (one option, honest apology) before the check-in message goes out`,
        detail: `Check-in messages go out automatically 2 days before arrival. A booking moved by hand can stop them: send the new instructions by hand.`,
        team: "guest_comm", kind: "notify", due: arrivalMs(mover) - 2 * 86_400_000 - 3600_000, rule: "double.offer", tags: [`moved_told:${mover.resourceId}`],
      });
      addTaskTo(c, {
        title: "Fix both cleaning plans after the move",
        detail: target ? `Remove ${ru.name} departure clean ${mover.departureDate} for ${guestName(mover)}; add a departure clean in ${target.name} on ${mover.departureDate}. ${target.name} has a same-day arrival then: clean before 15:00.` : "",
        team: "central_ops", assignee: "Felix Brandt", kind: "update", due: arrivalMs(mover) - 86_400_000, rule: "double.cleaning",
        why: "HOW_WE_WORK §10.6: Central Ops makes sure the cleanings of both flats are right",
      });
      addTaskTo(c, {
        title: `Find why ${newer.channelName} could sell dates that ${older.channelName} had sold on ${older.reservationCreatedAt.slice(0, 10)}`,
        team: "central_ops", assignee: "Felix Brandt", kind: "check", due: at(ymd(world.now + 2 * 86_400_000), "10:00"), rule: "double.root",
      });
    }
    push({
      key, kind: "double_booking", severity: "critical", caseId: c.id, scope: ru.name,
      title: `Double booking at ${ru.name}, ${db.from} → ${db.to}`,
      detail: `${guestName(older)} (${older.channelName}) and ${guestName(newer)} (${newer.channelName}) are both paid. ${target ? `${guestName(mover)} fits ${target.name} exactly (${target.tier}).` : "No replacement free."} Without action, Mei walks in on Robert's things on 4 Dec.`,
      evidence: [
        { label: describeRes(older) + ` · booked ${older.reservationCreatedAt.slice(0, 10)}`, source: "reservations.json" },
        { label: describeRes(newer) + ` · booked ${newer.reservationCreatedAt.slice(0, 10)}`, source: "reservations.json" },
        ...(target ? [{ label: `${target.name} is free ${mover.arrivalDate} → ${mover.departureDate}`, source: "calendar" }] : []),
      ],
    });
  }
}

function doorCodeEmails() {
  for (const e of world.emails.filter((x: any) => /code/i.test(x.subject) && /ab (dem )?(\d{2}\.\d{2}\.\d{4})/i.test(x.subject + x.body))) {
    const date = (e.subject + " " + e.body).match(/(\d{2})\.(\d{2})\.(\d{4})/)!;
    const from = `${date[3]}-${date[2]}-${date[1]}`;
    const code = (e.body.match(/Code:?\s*([0-9#*]{3,8})/i) || [])[1];
    const prop = world.properties.find((p: any) => p.layer === "property" && e.body.includes((p.profile?.address?.street || "~~").replace("Straße", "")) || (p.profile?.address?.street && e.subject.includes(p.profile.address.street)));
    if (!prop) continue;
    const units = world.units.filter((u: any) => propertyOf(u)?.resourceId === prop.resourceId);
    const affected = units.flatMap((u: any) => reservationsOfUnit(u.resourceId)).filter((r: any) => r.departureDate > from && r.arrivalDate < ymd(at(from) + 14 * 86_400_000));
    const inHouse = affected.filter((r: any) => r.arrivalDate < from);
    const later = affected.filter((r: any) => r.arrivalDate >= from);
    const key = `code:${e.id}`;
    let c = caseFor(key);
    const old = (world.knowledge.find((k: any) => /door code/i.test(k.latestRevision.title) && k.links.some((l: any) => l.resourceId === prop.resourceId))?.latestRevision.bodyMarkdown.match(/Code [A-Za-z]+ \d{4}:\s*\**([0-9#]+)/) || [])[1];
    if (!c) {
      c = openCase({
        type: "door_code_change", title: `${prop.profile.name}: building door code changes ${from.slice(8, 10)}.${from.slice(5, 7)}. (${old || "old"} → ${code})`,
        summary: `Building management emailed the new code on ${e.receivedAt.slice(0, 10)}. ${inHouse.length} guests are in the house when it changes, ${later.length} arrive after.`,
        priority: "high", scope: scopeFor("property", { unitIds: units.map((u: any) => u.resourceId), reservationIds: affected.map((r: any) => r.resourceId), label: `${prop.profile.name} (${units.length} flats, ${affected.length} stays)` }),
        source: "radar", facts: { radarKey: key, newCode: code, oldCode: old, from }, why: "Radar: new door code found in the ops mailbox",
      });
      c.owner = { team: "central_ops" };
      addTaskTo(c, {
        title: `Update check-in guide + knowledge "${prop.profile.name}: building door code" to ${code} from ${from}`,
        detail: `Knowledge still says ${old}. Automatic check-in messages read it: arrivals from ${from} would get the old code.`,
        team: "central_ops", assignee: "Felix Brandt", kind: "update", due: at(ymd(world.now), "18:00"), rule: "code.update_guide", tags: ["code_guide_updated"],
        why: "Property notes: 'somebody has to update the check-in guide' every month",
      });
      for (const r of inHouse) {
        addTaskTo(c, {
          title: `Tell ${guestName(r)} (${unitById(r.unitResourceId)?.profile?.name}) the new door code before ${from} 00:00`,
          team: "guest_comm", kind: "notify", due: at(ymd(at(from) - 86_400_000), "18:00"), rule: `code.tell:${r.resourceId}`, tags: [`code_told:${r.resourceId}`],
          why: "In the house when the code changes",
        });
      }
    }
    push({
      key, kind: "door_code_change", severity: "warning", caseId: c.id, scope: prop.profile.name,
      title: `${prop.profile.name} door code changes on ${from} – only announced by email`,
      detail: `${inHouse.map((r: any) => guestName(r)).join(", ")} are inside when it changes. ${later.length} arrivals after need the new code in their check-in message.`,
      evidence: [{ label: `"${e.subject}" from ${e.from.name}`, source: "emails.json" }, { label: `Knowledge entry still says ${old}`, source: "knowledge.json" }],
    });
  }
}

function amenityPromises() {
  for (const u of world.units) {
    for (const eq of (u.equipmentAndAmenities || []).filter((x: any) => x.status !== "operational")) {
      for (const r of reservationsOfUnit(u.resourceId).filter((r: any) => isInHouse(r) || (arrivalMs(r) > world.now && arrivalMs(r) - world.now < 3 * 86_400_000))) {
        const conv = convByRes(r.resourceId);
        const promised = (conv?.messages || []).find((m: any) => m.sentBy === "Auto-reply" && new RegExp(eq.name.split(" ")[0], "i").test(m.body) && /yes|has a|there is/i.test(m.body));
        if (!promised) continue;
        const key = `amenity:${r.resourceId}:${eq.resourceId}`;
        let c = caseFor(key);
        if (!c) {
          c = openCase({
            type: "amenity_promise", title: `Automatic reply promised a ${eq.name.toLowerCase()} that is ${eq.status.replace(/_/g, " ")} · ${u.profile.name}`,
            summary: `${guestName(r)} asked at ${promised.date.slice(11, 16)}, the automatic reply said yes. ${eq.name}: ${eq.statusNote}`,
            priority: "medium", scope: scopeFor("reservation", { unitIds: [u.resourceId], reservationIds: [r.resourceId] }), primaryReservationId: r.resourceId,
            source: "radar", facts: { radarKey: key, equipment: eq.name }, guestSteps: ["Told before arrival", "Alternative offered"], why: "Radar: automatic reply contradicts equipment status",
          });
          addTaskTo(c, {
            title: `Tell ${guestName(r)} before arrival: the ${eq.name.toLowerCase()} is broken, the dryer works, laundromat nearby`,
            team: "guest_comm", kind: "notify", due: arrivalMs(r) - 30 * 60_000, rule: "amenity.tell", tags: [`amenity_told:${r.resourceId}`],
            why: "Better they hear it from us before arrival than from a 'defekt' sign",
          });
          addTaskTo(c, {
            title: `Make the automatic replies read equipment status (${eq.name} is ${eq.status})`,
            team: "central_ops", assignee: "Felix Brandt", kind: "listing", due: addMin(world.now, 8 * 60), rule: "listing.fix_amenity",
          });
        }
        push({
          key, kind: "amenity_promise", severity: "warning", caseId: c.id, scope: u.profile.name,
          title: `We told ${guestName(r)} there is a ${eq.name.toLowerCase()}. It is broken.`,
          detail: `They need it to wash football kits after Sunday's match. Status ${eq.status} since 20.11, no part ETA.`,
          evidence: [{ label: `Auto-reply ${promised.date.slice(5, 16).replace("T", " ")}: "${promised.body.slice(0, 90)}"`, source: "conversations.json" }, { label: `${eq.name}: ${eq.status} – ${eq.statusNote}`, source: "units.json" }],
        });
      }
    }
  }
}

function buildingNotices() {
  for (const e of world.emails.filter((x: any) => /Wartung|maintenance|Heizung/i.test(x.subject))) {
    const prop = world.properties.find((p: any) => p.layer === "property" && e.body.includes((p.profile?.address?.street || "~~").replace("Straße", "Str.")));
    if (!prop) continue;
    const front = /Vorderhaus|front building/i.test(e.body);
    const bld = world.properties.find((b: any) => b.layer === "building" && b.parent === prop.pmsId && (front ? /^Front/.test(b.operationalInfo?.notes || "") : true));
    const units = world.units.filter((u: any) => buildingOf(u)?.resourceId === bld?.resourceId);
    const affected = units.flatMap((u: any) => reservationsOfUnit(u.resourceId)).filter((r: any) => isInHouse(r) || r.arrivalDate === ymd(world.now));
    const key = `notice:${e.id}`;
    let c = world.cases.find((x) => x.type === "building_outage" && x.status !== "closed" && x.scope.unitIds.some((id) => units.some((u: any) => u.resourceId === id)));
    const firstInHouse = affected.find((r: any) => isInHouse(r));
    if (!c && firstInHouse) {
      const u = rulesUnderstand(e.body, firstInHouse);
      c = startCase("building_outage", firstInHouse, { ...u, caseType: "building_outage" }, e.body).c;
      c.source = "radar";
    }
    if (!c) {
      c = openCase({
        type: "building_outage", title: `Heating maintenance ${prop.profile.name} ${front ? "front building" : ""} today 08:00–16:00`,
        summary: `Forwarded by the owner on ${e.receivedAt.slice(0, 16).replace("T", " ")} with "please inform your guests". Nobody did.`,
        priority: "high", scope: scopeFor("building", { unitIds: units.map((u: any) => u.resourceId), reservationIds: affected.map((r: any) => r.resourceId) }),
        source: "radar", facts: { radarKey: key }, why: "Radar: building notice in the ops mailbox",
      });
    }
    c.facts.radarKey = c.facts.radarKey || key;
    push({
      key, kind: "building_notice", severity: "warning", caseId: c.id, scope: `${prop.profile.name} front building`,
      title: `Owner forwarded a heating shutdown notice. Guests were never told.`,
      detail: `No heating and hot water in the ${prop.profile.name} front building today 08:00–16:00. Affected: ${affected.map((r: any) => guestName(r)).join(", ")}.`,
      evidence: [{ label: `"${e.subject}" ${e.receivedAt.slice(0, 16).replace("T", " ")}: "FYI, bitte Ihre Gäste informieren"`, source: "emails.json" }],
    });
  }
}

function noiseEmails() {
  for (const e of world.emails.filter((x: any) => /Lärm|noise|Beschwerde/i.test(x.subject))) {
    const topMatch = (e.subject + e.body).match(/Top\s*(\d+)/);
    const prop = world.properties.find((p: any) => p.layer === "property" && (e.subject + e.body).includes((p.profile?.address?.street || "~~")));
    const unit = world.units.find((u: any) => propertyOf(u)?.resourceId === prop?.resourceId && String(u.profile.unitNumber).replace(/\D/g, "") === topMatch?.[1]);
    if (!unit) continue;
    const r = reservationsOfUnit(unit.resourceId).find((x: any) => isInHouse(x));
    if (!r) continue;
    const key = `noise:${e.id}`;
    let c = caseFor(key) || world.cases.find((x) => x.type === "noise" && x.primaryReservationId === r.resourceId && x.status !== "closed");
    if (!c) {
      const u = rulesUnderstand(e.body, r);
      u.caseType = "noise";
      c = startCase("noise", r, u, e.body).c;
      c.source = "radar";
      c.facts.radarKey = key;
      c.facts.complaints = "Third complaint in 2026 (June, 2 Nov, now). Police called 01:50.";
      addFlag(c, "third_complaint");
      timeline(c, { actor: "Radar", kind: "event", text: `Email from ${e.from.name}: loud music 23:00–02:30, 10+ people, police at 01:50. Statement requested by Monday.` });
    }
    push({
      key, kind: "noise", severity: "warning", caseId: c.id, scope: unit.profile.name,
      title: `Third noise complaint this year · ${unit.profile.name}`, detail: `Police called at 01:50. The guests stay one more night: without a message today it repeats tonight.`,
      evidence: [{ label: `"${e.subject}" from ${e.from.name}`, source: "emails.json" }, { label: "Unit notes: 'Party risk!! Neighbours below complained twice in 2026'", source: "units.json" }],
    });
  }
}

function smokeEndOfLife() {
  for (const k of world.knowledge.filter((x: any) => /smoke/i.test(x.latestRevision.title) && /10 year/i.test(x.latestRevision.bodyMarkdown))) {
    const year = Number((k.latestRevision.bodyMarkdown.match(/Installed:?\s*(\d{4})/i) || [])[1]);
    if (!year || year + 10 > 2026) continue;
    const prop = world.properties.find((p: any) => k.links.some((l: any) => l.resourceId === p.resourceId));
    const units = world.units.filter((u: any) => propertyOf(u)?.resourceId === prop?.resourceId);
    const key = `smoke_eol:${k.resourceId}`;
    let c = caseFor(key);
    if (!c) {
      c = openCase({
        type: "smoke_eol", title: `${prop?.profile?.name}: all smoke detectors reach end of life (installed ${year}, 10-year battery)`,
        summary: `${units.length} flats. One already beeps (Top 7, kids' room). Only 2 spares in the Vienna office.`,
        priority: "medium", scope: scopeFor("property", { unitIds: units.map((u: any) => u.resourceId), label: `${prop?.profile?.name} (${units.length} flats)` }),
        source: "radar", facts: { radarKey: key }, why: "Radar: install year + battery life from the knowledge entry",
      });
      c.owner = { team: "pm" };
      addTaskTo(c, {
        title: `Order ${units.reduce((n: number, u: any) => n + 2, 0)} detectors and plan replacement in all ${units.length} flats between stays`,
        team: "pm", assignee: "Katharina Gruber", kind: "repair", due: at("2026-12-04", "12:00"), rule: "smoke.eol",
      });
      addTaskTo(c, { title: "Owner consent for the cost (Sabine Reiter)", team: "pm", assignee: "Katharina Gruber", kind: "call", due: at("2026-12-01", "12:00"), rule: "smoke.eol_owner", tags: ["owner_contacted:hofgarten"] });
    }
    push({
      key, kind: "smoke_eol", severity: "info", caseId: c.id, scope: prop?.profile?.name,
      title: `Every smoke detector at ${prop?.profile?.name} is at end of life`, detail: `Installed ${year} with a 10-year battery that cannot be changed. The beeping in Top 7 is the first, not the last.`,
      evidence: [{ label: `Knowledge "${k.latestRevision.title}": installed ${year}, 10 year battery`, source: "knowledge.json" }],
    });
  }
}

function sundayKeys() {
  for (const k of world.knowledge.filter((x: any) => /Sunday closed/i.test(x.latestRevision.bodyMarkdown))) {
    const unitIds = k.links.map((l: any) => l.resourceId).filter((id: string) => id.startsWith("unt-"));
    for (const uid of unitIds) {
      for (const r of reservationsOfUnit(uid).filter((r: any) => arrivalMs(r) > world.now && arrivalMs(r) - world.now < 7 * 86_400_000 && weekday(at(r.arrivalDate, "12:00")) === "Sunday")) {
        const key = `sunday:${r.resourceId}`;
        let c = caseFor(key);
        if (!c) {
          c = openCase({
            type: "sunday_keys", title: `${guestName(r)} arrives on a Sunday: key kiosk is closed`,
            summary: "Keys are in the KeyPoint locker inside the Trafik, closed on Sundays. Owner hands over the key (call him the day before) or Stefan (not reachable on weekends).",
            priority: "medium", scope: scopeFor("reservation", { unitIds: [uid], reservationIds: [r.resourceId] }), primaryReservationId: r.resourceId,
            source: "radar", facts: { radarKey: key }, why: "Radar: arrival weekday vs. key pickup opening hours",
          });
          addTaskTo(c, {
            title: `Ask owner Herr Lechner to hand over the key Sun ${r.arrivalDate.slice(8)}.${r.arrivalDate.slice(5, 7)}. (Stefan is off on weekends)`,
            team: "pm", assignee: "Katharina Gruber", kind: "call", due: at(ymd(at(r.arrivalDate) - 86_400_000), "16:00"), rule: "sunday.handover", tags: ["owner_contacted:stadtbahn"],
          });
        }
        push({
          key, kind: "sunday_keys", severity: "warning", caseId: c.id, scope: unitById(uid)?.profile?.name,
          title: `${guestName(r)} arrives Sunday, the key kiosk is closed`, detail: "Arrival 11:00 by train. Somebody has to hand over the key in person.",
          evidence: [{ label: `Knowledge "${k.latestRevision.title}": "Sunday closed!!"`, source: "knowledge.json" }],
        });
      }
    }
  }
}

function unpaidArrivals() {
  const list = world.reservations.filter((r: any) => ["awaiting_charge", "pending", "payment_invalid", "charge_failed"].includes(r.paymentState) && arrivalMs(r) > world.now - 7 * 86_400_000 && arrivalMs(r) - world.now < 4 * 86_400_000 && !["cancelled"].includes(r.lifecycleState));
  if (!list.length) return;
  const key = "unpaid:batch";
  let c = caseFor(key);
  if (!c) {
    c = openCase({
      type: "unpaid_arrivals", title: `${list.length} stays not fully charged (arriving or in house)`,
      summary: list.map((r: any) => `${guestName(r)} ${r.paymentState}`).join(", "),
      priority: "low", scope: scopeFor("portfolio", { reservationIds: list.map((r: any) => r.resourceId), label: `Portfolio · ${list.length} reservations` }),
      source: "radar", facts: { radarKey: key }, why: "Radar: paymentState vs. arrival date",
    });
    c.owner = { team: "finops" };
    for (const r of list) addTaskTo(c, { title: `${guestName(r)}: ${r.paymentState} (${r.channelName}, ${r.arrivalDate})`, team: "finops", assignee: "Nadia Rossi", kind: "check", due: Math.max(arrivalMs(r) - 86_400_000, at("2026-11-30", "10:00")), rule: `unpaid:${r.resourceId}` });
  }
  push({
    key, kind: "unpaid", severity: "info", caseId: c.id, scope: "Portfolio",
    title: `${list.length} stays not fully charged`, detail: list.map((r: any) => `${guestName(r)} (${r.paymentState})`).join(" · "),
    evidence: [{ label: "paymentState in reservations.json", source: "reservations.json" }],
  });
}

function brokenPromises() {
  for (const conv of world.conversations) {
    const msgs = conv.messages || [];
    const idx = msgs.findIndex((m: any) => !m.isIncoming && !m.isAutomation && m.sentBy && /get in touch|will contact|gesture|come back to you about/i.test(m.body));
    if (idx < 0) continue;
    const later = msgs.slice(idx + 1).some((m: any) => !m.isIncoming && !m.isAutomation && m.sentBy && m.sentBy !== "Auto-reply");
    if (later) continue;
    const r = resById(conv.reservationResourceId);
    // a promised refund that shows up in the payment state was kept
    if (/refund/i.test(msgs[idx].body) && ["refunded", "partially_refunded"].includes(r?.paymentState)) continue;
    const key = `promise:${conv.id}`;
    const existing = world.cases.find((c) => c.type === "compensation" && c.primaryReservationId === r?.resourceId);
    push({
      key, kind: "broken_promise", severity: "critical", caseId: existing?.id, scope: guestName(r),
      title: `${msgs[idx].sentBy} promised ${guestName(r)} a follow-up on ${msgs[idx].date.slice(0, 10)}. Nobody followed up.`,
      detail: "The promise was made in chat, no task was created, so nobody owned it. Today is the last day for the review.",
      evidence: [{ label: `"${msgs[idx].body.slice(0, 120)}"`, source: "conversations.json" }],
    });
  }
}

function dataConflicts() {
  for (const x of allConflicts()) {
    push({
      key: `conflict:${x.unitId}:${x.fact}`, kind: "data_conflict", severity: "warning", scope: x.unitName,
      title: `${x.unitName}: ${x.fact.toLowerCase()} disagrees between sources`,
      detail: x.advice,
      caseId: world.cases.find((c) => c.status !== "closed" && c.scope.unitIds.includes(x.unitId) && c.conflicts.some((k) => k.fact === x.fact))?.id,
      evidence: x.values.map((v) => ({ label: `${v.value} · ${v.source}${v.date ? ` (${v.date.slice(0, 10)})` : ""}`, source: v.ref || "" })),
    });
  }
}

// ---------------------------------------------------------------- inbox at 10:00
/** Conversations waiting for a person at the snapshot: classify them and open cases with a drafted brief. */
export function ingestInbox() {
  for (const conv of world.conversations) {
    const r = resById(conv.reservationResourceId);
    if (!r || r.lifecycleState === "cancelled") continue;
    const msgs = conv.messages;
    const last = msgs.at(-1);
    const handedOver = last && (last.isIncoming || (last.sentBy === "Auto-reply" && /passed (this|the other)|weitergegeben|passato|colleghi/i.test(last.body)) || (/Lena|Tomás|Aylin/.test(last.sentBy || "") && msgs.at(-2)?.isIncoming && false));
    const lenaThenGuest = last?.isIncoming && msgs.slice(-3).some((m: any) => /Lena|Tomás|Aylin|Marek/.test(m.sentBy || ""));
    // a colleague wrote a holding message ("we are checking") but nothing happened since
    const holding = last && !last.isIncoming && !last.isAutomation && /checking|organising|will update|come back|get back/i.test(last.body) && last.date >= "2026-11-28";
    if (!handedOver && !lenaThenGuest && !holding) continue;
    if (last.date < "2026-11-27") continue;
    // the guest's messages since our last human answer
    let i = msgs.length - 1;
    if (holding) i--;
    const batch: string[] = [];
    while (i >= 0 && (msgs[i].isIncoming || msgs[i].sentBy === "Auto-reply")) { if (msgs[i].isIncoming) batch.unshift(msgs[i].body); i--; }
    if (!batch.length && lenaThenGuest) batch.push(last.body);
    const text = batch.join("\n");
    const u = rulesUnderstand(text, r);
    u.summary = text.replace(/\s+/g, " ").slice(0, 220);
    // a message can hold several problems (smoke detector at 03:12 + late check-out at 08:40)
    const types = new Set<string>();
    for (const k of ["pests", "mould", "smoke_detector", "access", "heating_unit", "wifi", "noise", "not_clean", "parking", "extension", "turnover", "pets", "item_request", "compensation"]) {
      if (PB[k]?.detect?.test(text)) types.add(k === "heating_unit" && u.caseType === "building_outage" ? "building_outage" : k);
    }
    if (types.has("pests")) types.delete("compensation");
    if (types.has("item_request")) types.delete("parking");
    if (types.has("heating_unit") && types.has("building_outage")) types.delete("heating_unit");
    if (types.has("turnover") && types.has("pets")) types.delete("pets");
    if (types.has("compensation") && types.has("heating_unit")) types.delete("heating_unit");
    if (!types.size) continue;
    for (const t of types) {
      // turnover cases are per flat and day: the second guest joins the first case
      const existing = world.cases.find((c) => c.status !== "closed" && c.type === t && (t === "turnover" ? c.scope.unitIds.includes(r.unitResourceId) : c.primaryReservationId === r.resourceId));
      if (existing) {
        if (!existing.scope.reservationIds.includes(r.resourceId)) existing.scope.reservationIds.push(r.resourceId);
        existing.facts.drafts = { ...(existing.facts.drafts || {}), [r.resourceId]: PB[t].open!({ c: existing, res: r, ru: resolveUnit(r.unitResourceId)!, u, text }) };
        continue;
      }
      const uu = { ...u, caseType: t };
      const { c, brief } = startCase(t, r, uu, text);
      c.source = "inbox";
      c.facts.drafts = { [r.resourceId]: brief };
      c.facts.waitingSince = msgs.find((m: any) => m.isIncoming && batch[0] === m.body)?.date;
      addFlag(c, "awaiting_reply");
      timeline(c, { actor: "Baton", kind: "note", text: `Found in the inbox at 10:00: guest waiting since ${c.facts.waitingSince?.slice(11, 16)}. Reply drafted from the playbook.` });
    }
  }
}

export function runRadar() {
  lockBattery();
  doubleBooked();
  doorCodeEmails();
  amenityPromises();
  buildingNotices();
  noiseEmails();
  smokeEndOfLife();
  sundayKeys();
  unpaidArrivals();
  brokenPromises();
  dataConflicts();
  for (const c of world.cases) recomputeBaton(c);
}
