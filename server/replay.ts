// Replay the day. Every "what can still happen" event from situations.json, at its time.
// Events that start with "If" only happen when their condition holds in OUR world: if Baton
// already acted, the event is skipped and counted as an incident prevented.
// "Auto-staff" simulates colleagues working their tasks at the due time, so the day can run
// hands-free; switch it off to see what happens when nobody acts.
import type { Case, Task } from "./types.js";
import {
  world, resById, unitById, guestName, hhmm, dayLabel, at, ymd, addMin, tasksOf, caseById, log, lockById, resolveUnit, iso,
} from "./store.js";
import { addTaskTo, setTask, timeline, escalate, guestUpdate, setStatus, addFlag, changed, prevented, findCase, openCasesFor, recomputeBaton, scopeFor } from "./engine.js";
import { handleGuestMessage, pushMessage, releaseAfterVerification, proactiveUpdate } from "./agent.js";
import { draftReply } from "./copilot.js";
import { demoPhotoFor } from "./vision.js";
import { PB, relocationDecision } from "./playbook/playbooks.js";
import { TEAMS } from "./playbook/ontology.js";
import { isFree, overlaps } from "./availability.js";

export interface ReplayEvent { key: string; at: number; kind: string; by: string; text: string; refs: any; situation: string; title: string }

export function allEvents(): ReplayEvent[] {
  return world.situations
    .flatMap((s: any) => s.whatCanStillHappen.map((e: any, i: number) => ({ key: `${s.id}#${i}`, at: new Date(e.at).getTime(), kind: e.kind, by: e.by, text: e.text, refs: e.refs || {}, situation: s.id, title: s.title })))
    .sort((a: ReplayEvent, b: ReplayEvent) => a.at - b.at || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------- condition helpers
const tasksWithTag = (prefix: string) => world.tasks.filter((t) => t.tags.some((g) => g.startsWith(prefix)));
const tagDone = (prefix: string) => tasksWithTag(prefix).some((t) => t.status === "done");
const tagStarted = (prefix: string) => tasksWithTag(prefix).some((t) => ["in_progress", "done"].includes(t.status));
const ruleTask = (rule: string) => world.tasks.find((t) => t.rule === rule && t.status !== "cancelled");
const caseOfType = (type: string, pred: (c: Case) => boolean = () => true) => world.cases.find((c) => c.type === type && pred(c));
const forRes = (resId: string) => (c: Case) => c.primaryReservationId === resId || c.scope.reservationIds.includes(resId);
const accessFlag = (resId: string, flag: string) => world.cases.some((c) => forRes(resId)(c) && c.flags.includes(flag));

type Verdict = { fire: true } | { fire: false; reason: string; prevented?: boolean };
const FIRE: Verdict = { fire: true };
const skip = (reason: string, prev = true): Verdict => ({ fire: false, reason, prevented: prev });

// ---------------------------------------------------------------- event handlers
async function guestMsg(ev: ReplayEvent) {
  const resId = ev.refs.reservationResourceId;
  const attachments: string[] | undefined = ev.refs.attachments;
  // the situations describe photos in words; send a real photo so the vision path runs too
  const photo = attachments?.length ? demoPhotoFor(attachments.join(" ")) : null;
  const r = await handleGuestMessage(resId, ev.text, { at: ev.at, attachments: photo ? undefined : attachments, photo: photo || undefined });
  // in the replay the guest completes the SMS check on their own phone
  if (r.verify) {
    const v = world.verifications[resId];
    if (v) v.verifiedAt = world.now;
    await releaseAfterVerification(resId);
  }
}

function note(c: Case | undefined, actor: string, text: string, why?: string) {
  if (!c) return;
  timeline(c, { actor, kind: "event", text, why });
}

const BATTERY_LOCK = "sml-a8eb8ee4c426";
const batteriesChanged = () => tagDone(`batteries:${BATTERY_LOCK}`);

const RULES: Record<string, { cond?: () => Verdict; run?: (ev: ReplayEvent) => Promise<void> | void }> = {
  // ---------- S01 heating Loft 31
  "S01#1": {
    cond: () => (tagStarted("call:technician:unt-a80ad179fd0b") ? FIRE : skip("Nobody called Haustechnik Kowalczyk", false)),
    run: (ev) => {
      const t = ruleTask("heat.call_technician");
      if (!t) return;
      setTask(t, { status: "in_progress", result: "Kowalczyk: today 16:00 with weekend surcharge (180 EUR + hours), or Monday 08:00 normal rate" }, "Haustechnik Kowalczyk");
      note(caseById(t.caseId), "Haustechnik Kowalczyk", ev.text);
      if (world.replay.autoStaff) setTask(t, { chosen: "today", status: "done" }, t.assignee || "PM on call", "Child in a cold flat: the earliest option wins");
    },
  },
  "S01#2": {
    cond: () => (tagStarted("owner_contacted:lindenhof") ? FIRE : skip("Nobody wrote to the owner yet", false)),
    run: (ev) => {
      for (const t of tasksWithTag("owner_contacted:lindenhof").filter((t) => t.status !== "done" && t.status !== "cancelled")) {
        setTask(t, { status: "blocked", blockedReason: "Owner out of office until Mon 30.11", due: at("2026-11-30", "09:30") }, "Lindenhof Grundbesitz GmbH");
      }
      for (const c of world.cases.filter((c) => c.status !== "closed" && tasksOf(c.id).some((t) => t.tags.includes("owner_contacted:lindenhof")))) note(c, "Lindenhof Grundbesitz GmbH", "Auto-reply: out of office until Monday 30 November.", "PM lead decides spending alone until Monday (HOW_WE_WORK §11.5)");
    },
  },
  "S01#4": {
    cond: () => (ruleTask("heat.repair_today") ? FIRE : skip("The technician did not come today", false)),
    run: (ev) => {
      const t = ruleTask("heat.repair_today")!;
      const c = caseById(t.caseId)!;
      setTask(t, { status: "blocked", blockedReason: "Ignition electrode broken, part arrives Monday. No safe temporary fix." }, "Haustechnik Kowalczyk");
      addTaskTo(c, { title: "Fit the new ignition electrode Monday 08:00", team: "technician", assignee: "Haustechnik Kowalczyk", kind: "repair", due: at("2026-11-30", "08:00"), rule: "heat.repair_monday", why: "Part arrives Monday" });
      escalate(c, "urgent", "No heating until Monday with a 2-year-old: relocation decision now");
      const decided = tasksOf(c.id).some((x) => x.rule === "relocate.decide" && x.status === "done" && x.chosen && x.chosen !== "stay");
      if (!decided) {
        relocationDecision(c, resById(c.primaryReservationId), resolveUnit(c.scope.unitIds[0]), "No heating until Monday");
        guestUpdate(c, 2, "The part arrives Monday. We are deciding about tonight with you.");
      } else {
        guestUpdate(c, 2, "The part arrives Monday. Your hotel for tonight stands, and we keep it until the heating works.");
        addTaskTo(c, { title: "Extend the hotel until the boiler is fixed (Mon), refund the unused nights", team: "guest_comm", kind: "relocate", due: addMin(world.now, 60), rule: "relocate.extend_hotel", why: "Repair moved to Monday" });
      }
      c.nextGuestUpdateDue = addMin(world.now, 15);
    },
  },
  "S01#6": {
    cond: () => (tagStarted("owner_contacted:lindenhof") ? FIRE : skip("Owner was never asked about the boiler", false)),
    run: (ev) => {
      const t = ruleTask("heat.owner_boiler");
      if (t) {
        setTask(t, { status: "in_progress", blockedReason: undefined, result: "Frau Weiß wants to talk about the boiler offer by phone first" }, "Lindenhof Grundbesitz GmbH");
        addTaskTo(caseById(t.caseId)!, { title: "Phone call with Frau Weiß about the 4,380 EUR boiler offer", team: "pm", assignee: "Jonas Albrecht", kind: "call", due: addMin(world.now, 180), rule: "heat.owner_call" });
      }
    },
  },
  // ---------- S02 late arrival, studio lock
  "S02#0": {
    cond: () => (batteriesChanged() ? skip(`Battery alert never fired: batteries changed earlier`) : FIRE),
    run: () => {
      const d = lockById(BATTERY_LOCK);
      if (d) d.batteryLevel = 5;
      const c = caseOfType("lock_battery", (c) => c.status !== "closed");
      if (c) { escalate(c, "urgent", "Battery critical (5%) and the arrival is tonight"); note(c, "System", "Smart lock Lindenhof 11: battery critical (5%)."); }
    },
  },
  "S02#2": { run: (ev) => arrivalNote(ev, "Courtyard gate opened with his code") },
  "S02#3": { run: (ev) => arrivalNote(ev, "Front building door opened with his code") },
  "S02#4": {
    cond: () => (batteriesChanged() ? skip("Lock answered: batteries had been changed") : FIRE),
    run: (ev) => {
      const d = lockById(BATTERY_LOCK);
      if (d) d.status = "unreachable";
      for (const c of world.cases.filter((c) => c.status !== "closed" && (c.type === "lock_battery" || (c.type === "access" && forRes("rsv-198d6c3f0eda")(c))))) {
        c.facts.lockUnreachable = true;
        note(c, "System", "Keypad Lindenhof 11: code entered, lock not reachable.");
      }
    },
  },
  "S02#5": { cond: () => (batteriesChanged() ? skip("Daniel walked in with his personal code at 23:46") : FIRE) },
  "S02#6": {
    cond: () => (accessFlag("rsv-198d6c3f0eda", "backup_code_sent") ? skip("No call needed: the AI had already sent the backup code after the SMS check") : batteriesChanged() ? skip("Daniel got in at 23:46") : FIRE),
    run: (ev) => {
      const c = world.cases.find((c) => c.type === "access" && forRes("rsv-198d6c3f0eda")(c) && c.status !== "closed");
      note(c, "Night phone (Marek Nowak)", "Daniel calls the guest line. Marek opens the case in Baton: brief, lock status and the verified backup code are on one screen.");
    },
  },
  "S02#7": { cond: () => (accessFlag("rsv-198d6c3f0eda", "backup_code_sent") || batteriesChanged() ? skip("Daniel never had to chase us") : FIRE) },
  "S02#8": { cond: () => skip(accessFlag("rsv-198d6c3f0eda", "backup_code_sent") ? "The code came together with the key box location" : batteriesChanged() ? "Not needed, lock worked" : "Nobody sent him to the key box", accessFlag("rsv-198d6c3f0eda", "backup_code_sent") || batteriesChanged()) },
  "S02#9": { cond: () => (accessFlag("rsv-198d6c3f0eda", "backup_code_sent") || batteriesChanged() ? FIRE : skip("He is not inside", false)) },
  // ---------- S03 mould
  "S03#1": { cond: () => (tagStarted("owner_contacted:lindenhof") ? FIRE : skip("Nobody wrote to the owner yet", false)), run: () => {} },
  "S03#2": {
    cond: () => {
      const t = ruleTask("relocate.decide");
      const mould = caseOfType("mould");
      const decided = mould && tasksOf(mould.id).some((x) => x.rule === "relocate.decide" && x.status === "done");
      return decided ? skip("The Moreaus had their answer before 18:00, as they asked") : FIRE;
    },
  },
  "S03#3": {
    cond: () => {
      const mould = caseOfType("mould");
      const decided = mould && tasksOf(mould.id).some((x) => x.rule === "relocate.decide" && x.status === "done" && x.chosen !== "stay");
      return decided ? skip("The family was no longer in the flat") : FIRE;
    },
  },
  "S03#4": {
    cond: () => (ruleTask("mould.treat") && ["in_progress", "done", "blocked"].includes(ruleTask("mould.treat")!.status) ? FIRE : skip("Owner not told yet", false)),
    run: (ev) => {
      const c = caseOfType("mould");
      if (!c) return;
      note(c, "Lindenhof Grundbesitz GmbH", "Frau Weiß: mould comes from guests who do not air the flat, she will not pay for a move.");
      addTaskTo(c, { title: "Decide who carries the relocation cost (owner refuses)", detail: "4th mould complaint in 20 months with photos. Escalate to Guest Experience + PM lead with the history.", team: "guest_experience", assignee: "Priya Menon", kind: "decide", due: addMin(world.now, 240), rule: "mould.cost" });
    },
  },
  // ---------- S04 front building
  "S04#1": {
    cond: () => (tagStarted("visit:unt-6afae923ccc8") ? FIRE : skip("No wasted trip: the cause was found in the ops mailbox")),
  },
  "S04#2": {
    run: async (ev) => {
      const c = caseOfType("building_outage", (c) => c.status !== "closed");
      if (c) {
        c.facts.notice = { ...(c.facts.notice || {}), update: "New notice in the staircase: heating only works again on Monday." };
        escalate(c, "urgent", "Building heating out until Monday, guests in the front building over the weekend");
        addTaskTo(c, {
          title: "Bring electric heaters to every occupied flat in the front building (incl. Daniel Okafor arriving 23:30)",
          team: "pm", assignee: "Sophie Wendt", kind: "deliver", due: addMin(world.now, 120), rule: "bld.heaters", tags: ["visit:front_building"],
          why: "Building heating out until Monday (HOW_WE_WORK §11: assume no fix before the morning)",
        });
        addTaskTo(c, {
          title: "Tell Daniel Okafor before he lands: no heating / hot water in the building until Monday, heater is in the flat",
          team: "guest_comm", kind: "notify", due: at(ymd(world.now), "20:00"), rule: "bld.tell_arrival", tags: ["told_outage:rsv-198d6c3f0eda"],
        });
        const t = ruleTask("G1.compensation");
        guestUpdate(c, 2, "Building heating back on Monday. Heaters are on the way.");
      }
      await guestMsg(ev);
    },
  },
  "S04#3": {
    cond: () => (tagStarted("call:building_mgmt") ? FIRE : skip("Nobody called the building management", false)),
    run: (ev) => {
      const c = caseOfType("building_outage", (c) => c.status !== "closed");
      note(c, "HV Brandl (recording)", "Weekend recording: call back on Monday. For emergencies: number of a heating company.");
      if (c) addTaskTo(c, { title: "Call the emergency heating company from the HV recording", team: "pm", assignee: "Sophie Wendt", kind: "call", due: addMin(world.now, 15), rule: "bld.emergency_heating", why: "HOW_WE_WORK §11.5: no plan within 15 min → call again" });
    },
  },
  "S04#4": { run: (ev) => arrivalNote(ev, "Daniel Okafor arrives in the front building") },
  // ---------- S05 Kanalblick Loft
  "S05#0": { run: (ev) => logEvent(ev, "Olena arrives for the departure cleaning, previous guests still inside (check-out was 11:00).") },
  "S05#1": { run: (ev) => { const r = resById("rsv-844fbcc19919"); if (r) r.lifecycleState = "post_checkout"; logEvent(ev, "Tobias Keller checked out (90 min late)."); } },
  "S05#2": { run: (ev) => { const j = world.jobs.find((j: any) => j.reservationResourceId === "rsv-844fbcc19919"); if (j) { j.status = "finished"; j.statusName = "Finished"; j.finishedAt = iso(world.now); } logEvent(ev, "Departure cleaning Kanalblick Loft set to Finished, checklist all ticked."); } },
  "S05#8": {
    run: (ev) => {
      const c = caseOfType("door_code_change");
      note(c, "System", "Building door code is now the December code.");
      logEvent(ev, "Kanalblick building door code changed to the December code.");
    },
  },
  "S05#9": { cond: () => (tagDone("code_told:rsv-7d4f21c4d58c") ? skip("Carlos had the new code since Monday") : FIRE) },
  // ---------- S06 Top 7
  "S06#1": {
    run: async (ev) => {
      const j = world.jobs.find((j: any) => j.unitResourceId === "unt-7c8c5824772c" && j.scheduledDate === ymd(world.now));
      if (j) j.scheduledTime = "12:00";
      const c = caseOfType("turnover", (c) => c.status !== "closed");
      if (!c) return;
      note(c, "Sauber & Co Wien", ev.text);
      const start = at(ymd(world.now), "12:00");
      c.facts.turnover = { ...c.facts.turnover, cleanerStart: start, ready: addMin(start, 180) };
      const t = tasksOf(c.id).find((x) => x.rule === "turnover.cleaner");
      if (t) setTask(t, { due: start, detail: "Dario starts 12:00 (partner update 10:20)." }, "Baton", "Cleaner moved: check-out and arrival times follow");
      // the cleaning moved: Baton re-plans and tells both guests without being asked
      pushMessage("rsv-20f03ee86992", "Hallo Markus, gute Nachricht: Unsere Reinigung beginnt heute erst um 12:00. Sie können also ohne Aufpreis bis 11:45 bleiben. Den Rauchmelder dürfen Sie bis dahin von der Decke abdrehen. Arbio", { incoming: false, sentBy: "Baton AI", automation: true });
      pushMessage("rsv-a461f8854adb", "Hallo Emma, ein ehrliches Update: Die Reinigung beginnt um 12:00 und dauert etwa 3 Stunden, die Wohnung ist also gegen 15:00 fertig. Am Hauptbahnhof gibt es eine Gepäckaufbewahrung (6 bis 22 Uhr). Ich schreibe Ihnen, sobald die Reinigung fertig ist. Arbio", { incoming: false, sentBy: "Baton AI", automation: true });
      timeline(c, { actor: "AI agent", kind: "message", text: "Proactive update to both families after the cleaner moved to 12:00 (late check-out 11:45 free; arrival ~15:00).", why: "Ticket changed → guests told without asking (G7)" });
      guestUpdate(c, 2, "Late check-out until 11:45 · flat ready ~15:00");
    },
  },
  "S06#4": {
    run: (ev) => {
      const c = caseOfType("smoke_detector");
      note(c, "Dario Lukić", ev.text, tagDone("smoke_replace:unt-7c8c5824772c") ? "Already replaced" : "Katharina is already bringing a spare from the office");
    },
  },
  "S06#5": { cond: () => (tagDone("smoke_replace:unt-7c8c5824772c") ? skip("New detector installed before the Berger family came in") : FIRE) },
  // ---------- S07 extension, new booking
  "S07#1": {
    run: (ev) => {
      const unit = "unt-f7264edf7620";
      const held = !isFree(unit, "2026-11-29", "2026-12-02");
      if (held) {
        logEvent(ev, "New Airbnb request for Hofgarten Penthouse 29.11–02.12 was refused by the calendar: Baton had already held the flat.");
        prevented("Penthouse was held for a relocated guest before the new Airbnb booking at 14:20 could take it");
        return;
      }
      const r = {
        resourceId: "rsv-new-airbnb-p12", isCurrent: true, externalId: "AIR-NEW", unitResourceId: unit, sourcePms: "channel_manager", channelName: "airbnbOfficial",
        listingName: "Hofgarten Penthouse", lifecycleState: "confirmed", paymentState: "paid", reservationCreatedAt: iso(world.now), arrivalDate: "2026-11-29", departureDate: "2026-12-02",
        checkInTime: "15:00", checkOutTime: "10:00", totalPrice: 690, totalPaid: 690,
        guest: { firstName: "New", lastName: "Airbnb guest", fullName: "New Airbnb guest", composition: { numberOfGuests: 2, adults: 2, children: 0, infants: 0, pets: 0 }, preferredLanguage: "en" },
        pricing: { nightlyRate: 230 }, operationalData: {},
      };
      world.reservations.push(r);
      logEvent(ev, "New Airbnb booking: Hofgarten Penthouse 29.11 → 02.12, 2 guests.");
      // tickets that counted on the Penthouse change themselves
      for (const t of world.tasks.filter((t) => t.status !== "done" && t.status !== "cancelled" && t.tags.some((g) => g.startsWith(`hold:${unit}:`)))) {
        const [, , from, to] = t.tags.find((g) => g.startsWith(`hold:${unit}:`))!.split(":");
        if (overlaps(from, to, r.arrivalDate, r.departureDate)) {
          setTask(t, { status: "blocked", blockedReason: "Penthouse just got booked on Airbnb (14:20). Find another option." }, "System", "Calendar changed under an open relocation");
          escalate(caseById(t.caseId)!, "urgent", "The planned replacement flat was booked by someone else");
        }
      }
      const ext = caseOfType("extension", (c) => c.status !== "closed");
      if (ext) note(ext, "System", "Penthouse is no longer an option for the extension (new Airbnb booking 29.11–02.12).");
    },
  },
  // ---------- S08 Kanalblick 1.2 double booking
  "S08#1": { run: (ev) => checkinAutomation(ev, "rsv-e4c67947410e") },
  "S08#2": { run: (ev) => checkinAutomation(ev, "rsv-35d51096e409") },
  "S08#4": { cond: () => (tagDone("double_resolved") ? skip("Robert Kline stayed in Kanalblick Loft. Mei found an empty, clean flat") : FIRE) },
  // ---------- S09 internet
  "S09#1": {
    run: async (ev) => {
      const c = world.cases.find((c) => c.type === "wifi" && c.status !== "closed");
      if (!c) return logEvent(ev, ev.text);
      note(c, "Provider status page", "Fiber outage in 12047 Berlin Neukölln, expected fix 13:00.");
      c.facts.cause = "Provider fiber outage 12047, ETA 13:00";
      const rep = tasksOf(c.id).find((t) => t.rule === "wifi.repair");
      if (rep && rep.status !== "done") setTask(rep, { status: "cancelled", result: "Not our router: provider outage" }, "Baton", "Provider outage confirmed: nothing to repair");
      guestUpdate(c, 2, "Provider outage in your area, expected back around 13:00.");
      pushMessage(c.primaryReservationId!, "Hi Henrik, we found the cause: there is a fiber outage of the provider in your area (12047 Neukölln). They expect it to be fixed around 13:00. It is not the router, so no need to try anything else. I will check in with you at 13:15. Arbio", { incoming: false, sentBy: "Baton AI", automation: true });
      timeline(c, { actor: "AI agent", kind: "message", text: "Proactive update: provider outage, ETA 13:00." });
    },
  },
  // ---------- S10 noise
  "S10#1": {
    run: (ev) => {
      const c = world.cases.find((c) => c.type === "noise");
      note(c, "Sabine Reiter (owner)", ev.text);
      const t = c && tasksOf(c.id).find((x) => x.rule === "noise.owner");
      if (t && t.status === "todo") setTask(t, { due: addMin(world.now, 30) }, "Baton", "Owner is asking now: call within 30 minutes");
    },
  },
  "S10#2": {
    cond: () => (tagDone("noise_warned:rsv-7cb7747f20b4") ? skip("Guests were reminded of the house rules at the afternoon; quiet night") : FIRE),
    run: (ev) => {
      const c = world.cases.find((c) => c.type === "noise");
      if (!c) return;
      note(c, "Hausverwaltung Pichler", "It is loud again on the terrace (22:30).");
      escalate(c, "urgent", "Second night of noise");
      addTaskTo(c, { title: "Call the guests now; if it continues, Katharina goes there", team: "guest_comm", assignee: "Marek Nowak", kind: "call", due: addMin(world.now, 10), rule: "noise.call_now" });
    },
  },
  "S10#3": {
    run: (ev) => {
      const c = world.cases.find((c) => c.type === "noise");
      if (!c) return;
      const t = tasksOf(c.id).find((x) => x.rule === "noise.damage_check");
      if (t) setTask(t, { status: "done", result: "2 broken glasses, cigarette ends on the terrace, red wine stain on the sofa" }, "Dario Lukić");
      addTaskTo(c, { title: "Damage claim via Booking.com with photos (glasses, sofa cleaning)", team: "guest_experience", assignee: "Priya Menon", kind: "refund", due: at("2026-11-30", "12:00"), rule: "noise.claim" });
    },
  },
  // ---------- S11 bed bugs
  "S11#3": {
    cond: () => (tagStarted("owner_contacted:stadtbahn") ? skip("Herr Lechner heard it from us first, not from the kiosk") : FIRE),
    run: (ev) => {
      const c = caseOfType("pests");
      note(c, "Herbert Lechner (owner)", ev.text);
      if (c) escalate(c, "urgent", "Owner learned it from the kiosk, not from us");
    },
  },
  "S11#4": {
    cond: () => (tagStarted("call:pest_control") ? FIRE : skip("Nobody called pest control (still waiting for the owner)", false)),
    run: (ev) => {
      const c = caseOfType("pests");
      const t = c && tasksOf(c.id).find((x) => x.rule === "pests.book");
      if (t) setTask(t, { status: "done", result: "First visit Wed 02.12, second visit 16.12" }, "Schädlingsfrei Wien");
      if (c) { c.facts.blockedTo = "2026-12-17"; note(c, "Schädlingsfrei Wien", "First visit Wed 02.12, second 14 days later. Flat stays blocked until 17.12."); }
    },
  },
  // ---------- S12 Owen
  "S12#0": { cond: () => (ruleDone("G1.compensation", "rsv-4008fed7aa7f") ? skip("Owen got an answer before 15:00") : FIRE) },
  "S12#1": {
    cond: () => {
      const c = world.cases.find((c) => c.type === "compensation" && c.primaryReservationId === "rsv-4008fed7aa7f");
      const offered = c?.compensation?.offeredEur;
      if (!offered) return skip("No offer made yet", false);
      return offered < 0.4 * 585.3 ? FIRE : skip("Offer met his request", false);
    },
  },
  "S12#2": {
    cond: () => (ruleDone("G1.compensation", "rsv-4008fed7aa7f") ? skip("Owen got his answer the same day. No 2-star review") : FIRE),
    run: (ev) => {
      const c = world.cases.find((c) => c.type === "compensation" && c.primaryReservationId === "rsv-4008fed7aa7f");
      if (!c) return;
      note(c, "Airbnb", "2-star review published: cold night, long wait for the technician, promise not kept.");
      addTaskTo(c, { title: "Respond publicly to the 2-star review, follow up with Owen", team: "guest_experience", assignee: "Priya Menon", kind: "notify", due: at("2026-11-30", "10:00"), rule: "comp.review" });
    },
  },
  // ---------- S13 dog
  "S13#1": {
    cond: () => {
      const c = world.cases.find((c) => c.type === "pets" && c.primaryReservationId === "rsv-972e641d2606");
      const answered = (world.conversations.find((x: any) => x.reservationResourceId === "rsv-972e641d2606")?.messages || []).some((m: any) => m.sentBy === "Baton AI" || (!m.isIncoming && !m.isAutomation && m.sentBy && m.sentBy !== "Auto-reply"));
      return answered ? skip("Julia got a clear answer (and a free cancellation offer) on Saturday") : FIRE;
    },
  },
};

function ruleDone(rule: string, resId: string) {
  return world.tasks.some((t) => t.rule === rule && t.status === "done" && caseById(t.caseId)?.primaryReservationId === resId) ||
    (world.conversations.find((x: any) => x.reservationResourceId === resId)?.messages || []).some((m: any) => !m.isIncoming && m.date > "2026-11-28T09:00" && (m.sentBy === "Baton AI" && /offer|refund|EUR/i.test(m.body) || (!m.isAutomation && m.sentBy && m.sentBy !== "Auto-reply")));
}

function logEvent(ev: ReplayEvent, text: string) {
  log({ kind: "event", text, actor: ev.by });
}

function arrivalNote(ev: ReplayEvent, text: string) {
  const resId = ev.refs.reservationResourceId || "rsv-198d6c3f0eda";
  for (const c of openCasesFor(resId)) note(c, "System", text);
  logEvent(ev, text);
}

function checkinAutomation(ev: ReplayEvent, resId: string) {
  const r = resById(resId);
  if (!r) return;
  const moved = world.tasks.find((t) => t.tags.includes(`relocate:${resId}`) && t.status === "done");
  const unitName = moved ? "Kanalblick Loft" : r.listingName;
  const updated = tagDone("code_guide_updated");
  const code = updated ? "8124#" : "4471#";
  pushMessage(resId, `Hi ${r.guest.firstName}, your stay at ${unitName} starts on ${r.arrivalDate}. Check-in from 15:00. Address: Am Kanalbogen 7, 12047 Berlin. Building door code: ${code}. Key box in the bike room.`, { incoming: false, sentBy: "Arbio (automatic message)", automation: true });
  const c = caseOfType("door_code_change");
  if (!updated) {
    if (c) { escalate(c, "urgent", `Check-in message to ${guestName(r)} went out with the OLD code`); note(c, "System", `Automatic check-in message to ${guestName(r)} contained the old code 4471#.`); }
  } else {
    prevented(`Check-in message to ${guestName(r)} had the new December code${moved ? " and the new flat" : ""}`, c?.id);
  }
}

// ---------------------------------------------------------------- auto-staff: simulated colleagues
const NOTIFY_TEXT: Record<string, (t: Task, resId: string) => string | null> = {
  "bld.notify_all": (_t, id) => `Hi ${resById(id)?.guest?.firstName}, a heads-up from Arbio: the building management replaces the pump of the central heating today until about 16:00. Until then there is no hot water and no heating in the front building. Sorry for the short notice. Arbio`,
  "noise.warn": (_t, id) => `Hi ${resById(id)?.guest?.firstName}, a friendly but important note: the neighbours complained about noise last night and the police came. This building is strict: quiet hours 22:00 to 06:00, at most 4 people in the flat, no visitors after 22:00, and the terrace is closed in winter. Thanks for keeping tonight quiet. Arbio`,
  "amenity.tell": (_t, id) => `Hi ${resById(id)?.guest?.firstName}, sorry, a correction before you arrive: the washing machine in the loft is broken (we are waiting for a spare part), our automatic reply was wrong. The dryer works, and there is a laundromat nearby, we will send you the address. Arbio`,
  "double.offer": (_t, id) => `Hi ${resById(id)?.guest?.firstName}, an honest apology: we made a mistake in our calendar for Kanalblick 1.2. We have held Kanalblick Loft for you instead, same building, 4th floor, bigger (up to 5 guests), same dates, no extra cost. Is that OK for you? Arbio`,
};

function notifyFor(t: Task) {
  const resIds = t.tags.map((g) => g.split(":")).filter((p) => ["told_outage", "noise_warned", "code_told", "amenity_told", "moved_told"].includes(p[0])).map((p) => p[1]);
  for (const id of resIds) {
    const r = resById(id);
    if (!r) continue;
    let text = NOTIFY_TEXT[t.rule || ""]?.(t, id);
    if (!text && t.rule?.startsWith("code.tell")) {
      const c = caseById(t.caseId);
      text = `Hi ${r.guest.firstName}, the building door code at Am Kanalbogen 7 changes on 1 December at 00:00. From then please use ${c?.facts.newCode}. Your apartment code stays the same. Arbio`;
    }
    if (!text && t.rule === "bld.tell_arrival") text = `Hi ${r.guest.firstName}, before you land: the central heating of the building is out until Monday (building maintenance). An electric heater is waiting for you in the flat and hot water may be cold. We are sorry. Arbio`;
    if (text) pushMessage(id, text, { incoming: false, sentBy: t.assignee && TEAMS[t.team] ? (t.team === "guest_comm" ? "Lena Hartmann" : t.assignee) : "Lena Hartmann", automation: false });
  }
}

export function autoStaffTick() {
  if (!world.replay.autoStaff) return;
  for (const t of world.tasks) {
    if (!["todo", "in_progress"].includes(t.status) || !t.due || t.due > world.now) continue;
    if (t.team === "technician" || t.team === "guest" || t.team === "owner" || t.tags.includes("world")) continue;
    const c = caseById(t.caseId);
    if (!c || c.status === "closed") continue;
    const open = TEAMS[t.team].hours(world.now).open || c.priority === "urgent";
    if (!open) continue;
    const who = t.assignee || (t.team === "guest_comm" ? (Number(hhmm(world.now).slice(0, 2)) >= 15 || Number(hhmm(world.now).slice(0, 2)) < 7 ? "Tomás Ribeiro" : "Lena Hartmann") : TEAMS[t.team].label);
    // calls with options wait for the other side to call back (a world event), unless nobody will
    if (t.kind === "call" && t.options?.length && t.status === "todo") {
      setTask(t, { status: "in_progress" }, who, "Called, waiting for the callback");
      continue;
    }
    if (t.kind === "call" && t.options?.length) continue;
    if (t.tags.includes("call:pest_control") && t.status === "todo") continue;
    const chosen = t.options?.[0]?.id;
    if (t.tags.some((g) => /^(told_outage|noise_warned|code_told|amenity_told|moved_told):/.test(g))) notifyFor(t);
    if (t.rule === "pests.owner") {
      const book = world.tasks.find((x) => x.caseId === t.caseId && x.rule === "pests.book");
      if (book && book.status === "blocked") setTask(book, { status: "todo", blockedReason: undefined }, "Katharina Gruber", "Owner agreed: he wants Schädlingsfrei Wien (he chose them himself)");
    }
    setTask(t, { status: "done", chosen, result: t.result || (chosen ? `Chose: ${t.options![0].label}` : undefined) }, who, "Simulated colleague (auto-staff)");
    if (t.rule === "lock.verify_code") {
      const c2 = caseById(t.caseId);
      if (c2) { c2.conflicts = c2.conflicts.map((x) => ({ ...x, advice: "Confirmed on site: 2580 opens the box. Knowledge entry fixed." })); c2.facts.verifiedCode = "2580"; }
    }
    if (t.tags.some((g) => g.startsWith("hold:"))) {
      const [, unitId, from, to] = t.tags.find((g) => g.startsWith("hold:"))!.split(":");
      const resId = t.tags.find((g) => g.startsWith("relocate:"))?.split(":")[1];
      const src = resById(resId);
      if (isFree(unitId, from, to, undefined)) {
        world.reservations.push({
          resourceId: `hold-${unitId}-${from}`, unitResourceId: unitId, channelName: "hold", listingName: unitById(unitId)?.profile?.name, lifecycleState: "confirmed", paymentState: "paid",
          arrivalDate: from, departureDate: to, checkInTime: "15:00", checkOutTime: "11:00", reservationCreatedAt: iso(world.now),
          guest: { firstName: src?.guest?.firstName, lastName: src?.guest?.lastName, fullName: `HOLD for ${guestName(src)}`, composition: src?.guest?.composition || { numberOfGuests: 2 } }, pricing: {}, operationalData: {},
        });
        log({ kind: "task", text: `Calendar hold: ${unitById(unitId)?.profile?.name} ${from} → ${to} for ${guestName(src)}`, caseId: t.caseId, actor: who });
      }
    }
  }
}

// ---------------------------------------------------------------- the clock
let busy = false;

export async function advanceTo(target: number) {
  if (busy) return;
  busy = true;
  try {
    const events = allEvents();
    // with Baton running, nobody waits: the AI answers the 10:00 backlog first
    if (world.replay.autoStaff && world.cases.some((c) => c.flags.includes("awaiting_reply"))) await catchUpInbox();
    while (world.now < target) {
      const next = events.find((e) => e.at > world.now - 1 && e.at <= target && !world.replay.fired.includes(e.key) && !world.replay.skipped.some((s) => s.key === e.key));
      const stepTo = Math.min(target, next ? next.at : target, world.now + 15 * 60_000);
      world.now = Math.max(world.now, stepTo);
      autoStaffTick();
      for (const e of events.filter((e) => e.at <= world.now && !world.replay.fired.includes(e.key) && !world.replay.skipped.some((s) => s.key === e.key))) {
        await processEvent(e);
      }
      await checkGuestUpdates();
    }
  } finally {
    busy = false;
    changed();
  }
}

async function processEvent(e: ReplayEvent) {
  const rule = RULES[e.key] || {};
  const v = rule.cond ? rule.cond() : FIRE;
  if (!v.fire) {
    world.replay.skipped.push({ key: e.key, reason: v.reason });
    log({ kind: "replay", text: `${e.situation} ${hhmm(e.at)} skipped: ${v.reason}`, actor: "Replay" });
    if (v.prevented) {
      const c = world.cases.find((c) => (e.refs.reservationResourceId && forRes(e.refs.reservationResourceId)(c)) || (e.refs.unitResourceId && c.scope.unitIds.includes(e.refs.unitResourceId)));
      prevented(`${e.situation} · ${hhmm(e.at)}: ${v.reason}`, c?.id);
    }
    return;
  }
  world.replay.fired.push(e.key);
  log({ kind: "replay", text: `${e.situation} ${hhmm(e.at)} · ${e.by}: ${e.text.slice(0, 140)}`, actor: e.by });
  try {
    if (rule.run) await rule.run(e);
    else if (e.kind === "guest_message") await guestMsg(e);
    else logEvent(e, e.text);
  } catch (err: any) {
    log({ kind: "system", text: `Replay error ${e.key}: ${err?.message}`, actor: "Replay" });
  }
}

/** Rule G11: an affected guest gets an update without asking. The AI sends it (07–23h); otherwise flag it. */
async function checkGuestUpdates() {
  const h = Number(hhmm(world.now).slice(0, 2));
  for (const c of world.cases) {
    if (["closed", "fixed", "waiting"].includes(c.status) || !c.nextGuestUpdateDue || world.now <= c.nextGuestUpdateDue) continue;
    const affected = ["urgent", "high"].includes(c.priority) && c.primaryReservationId && isInHouseRes(c.primaryReservationId);
    if (affected && h >= 7 && h < 23 && (c.facts.autoUpdates || 0) < 5 && !c.flags.includes("awaiting_reply")) {
      await proactiveUpdate(c);
      c.nextGuestUpdateDue = world.now + 30 * 60_000;
      c.flags = c.flags.filter((f) => f !== "guest_update_overdue");
    } else if (!c.flags.includes("guest_update_overdue") && c.primaryReservationId && isInHouseRes(c.primaryReservationId)) {
      addFlag(c, "guest_update_overdue");
      timeline(c, { actor: "Baton", kind: "escalation", text: "Guest update overdue (rule G11)" });
    }
  }
}
const isInHouseRes = (id: string) => { const r = resById(id); return !!r && r.arrivalDate <= ymd(world.now) && r.departureDate >= ymd(world.now); };

/** Let the AI answer every guest who was waiting at 10:00, from the playbook drafts. */
export async function catchUpInbox() {
  const waiting = world.cases.filter((x) => x.flags.includes("awaiting_reply"));
  const jobs = waiting.flatMap((c) => Object.entries<any>(c.facts.drafts || {}).map(([resId, brief]) => ({ c, resId, brief })));
  waiting.forEach((c) => { c.flags = c.flags.filter((f) => f !== "awaiting_reply"); });
  // all guests at once: nobody should wait for the AI to finish writing to someone else
  const drafts = await Promise.all(jobs.map((j) => draftReply(j.c, j.resId, undefined, "fast")));
  jobs.forEach((j, i) => {
    pushMessage(j.resId, drafts[i].text.replace(/Lena, Arbio\s*$/, "Arbio"), { incoming: false, sentBy: "Baton AI", automation: true });
    timeline(j.c, { actor: "AI agent", kind: "message", text: `Replied to ${guestName(resById(j.resId))} from the playbook brief${j.brief.handover ? " (a colleague keeps the case)" : ""}` });
    j.c.nextGuestUpdateDue = world.now + 30 * 60_000;
  });
  if (jobs.length) log({ kind: "ai_reply", text: `AI answered ${jobs.length} guests who were waiting at ${hhmm(world.now)}`, actor: "AI agent" });
  return jobs.length;
}

export function replayStatus() {
  const events = allEvents();
  return {
    now: world.now,
    autoStaff: !!world.replay.autoStaff,
    playing: world.replay.playing,
    speed: world.replay.speed,
    fired: world.replay.fired,
    skipped: world.replay.skipped,
    next: events.filter((e) => !world.replay.fired.includes(e.key) && !world.replay.skipped.some((s) => s.key === e.key)).slice(0, 6).map((e) => ({ key: e.key, at: e.at, by: e.by, kind: e.kind, text: e.text, situation: e.situation, conditional: /^If /.test(e.text) })),
    events: events.map((e) => ({ key: e.key, at: e.at, situation: e.situation, kind: e.kind, by: e.by, text: e.text, conditional: /^If /.test(e.text), state: world.replay.fired.includes(e.key) ? "fired" : world.replay.skipped.find((s) => s.key === e.key) ? "skipped" : "pending", reason: world.replay.skipped.find((s) => s.key === e.key)?.reason })),
  };
}
