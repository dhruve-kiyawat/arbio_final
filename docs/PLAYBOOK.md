# Playbook reference

_Generated from `server/playbook/` by `npm run docs`. This is exactly what the running system does._

The playbook decides what happens in a case: which steps, which team, when to escalate, what the guest is told and what nobody may do. Gemini only understands messages and words replies; every promise comes from here.

## Global rules

| Id | Rule | Source |
|---|---|---|
| G1 | Fix first, compensate second. Try to solve it before handing over. | HOW_WE_WORK |
| G2 | Hand over to a team, not a person. Guest Communication stays responsible for the guest. | HOW_WE_WORK |
| G3 | Urgent: at once. High: within 2 hours. Medium: same working day. Low: within 24 hours. | HOW_WE_WORK |
| G4 | A case is done only when the fix is confirmed AND the guest was told. A refund alone does not close a case. | HOW_WE_WORK |
| G5 | A threat of a bad review does not change the compensation amount. | HOW_WE_WORK |
| G6 | Owners talk only to Property Management. Repairs above budget need the owner's written consent. | HOW_WE_WORK |
| G7 | Never ask a guest to wait without telling them until when. | HOW_WE_WORK §9 |
| G8 | Danger first: if anyone is in danger (child locked in, medical need, gas, fire) the guest calls 112 first. | HOW_WE_WORK §6, §11 |
| G9 | Technicians never promise guests dates or money. Only Guest Communication does, after PM confirmed. | HOW_WE_WORK §7 |
| G10 | Door and key box codes are only given after the guest's identity is verified (2FA to the phone on the booking). | Baton addition |
| G11 | Every open guest case gets an update at least every 30 minutes while the guest is affected. | HOW_WE_WORK §11, extended |
| G12 | When sources disagree (unit notes, knowledge, emails), say so, use the newest, and open a task to fix the stale one. | Baton addition |
| G13 | When a unit has an open problem, check the next arriving guest before the problem reaches them. | Baton addition |

## Teams

| Team | Does |
|---|---|
| Baton AI agent | Answers guests 24/7 from unit data, knowledge and the playbook. Solves simple cases alone, hands over the rest with a full brief. |
| Guest Communication | Owns every guest-facing case. Talks to the guest, decides compensation within limits. |
| Property Management | Local team on the ground: owners, technicians, cleaning partners, visits. |
| Cleaning partner | Departure cleanings, extra cleanings, bringing items, checking keys. |
| Technician | External companies. Do the work, report back. Never promise guests dates or money. |
| Guest Experience | Compensation above GC limits, refunds, reviews, escalated guests. |
| Central Ops | Calendar, availability, relocations, listings on Airbnb, Booking.com, Expedia. |
| FinOps | Payments, deposits, payouts, invoices. |
| Owner | Owns the flat. Talks only to Property Management. Consent in writing for repairs over budget. |
| Building management | Runs common parts: central heating, house door, garage. Not Arbio, not the owner. |

## Compensation limits (our assumption, editable in `server/playbook/ontology.ts`)

- Guest Communication alone: up to 15% of the stay and at most 120 EUR.
- Guest Experience approves up to 600 EUR; above that, senior + Finance.
- Share of the nightly rate per affected night: minor 15%, moderate 30%, major 50%, unusable 100%.
- Approving above the GC limit requires a Vonage step-up code.

## Case types

| Group | Case type | Key | Starts at | Scope |
|---|---|---|---|---|
| Safety | Emergency: gas, fire, smoke, flooding | `emergency` | urgent | unit |
| Safety | Smoke detector beeping | `smoke_detector` | high | unit |
| Safety | Bed bugs / pests | `pests` | urgent | unit |
| Heating & water | No heating or hot water (flat's own boiler) | `heating_unit` | high | reservation |
| Heating & water | Building-wide outage (central heating, hot water, water, power, lift, house door) | `building_outage` | high | building |
| Access | Guest cannot get into the flat | `access` | urgent | reservation |
| Access | Parking and garage access | `parking` | medium | reservation |
| Repairs | Mould or damp, health concern | `mould` | high | unit |
| Repairs | Something in the flat is broken | `broken_item` | medium | unit |
| Repairs | Wifi / internet does not work | `wifi` | medium | reservation |
| Cleaning | Flat not clean or incomplete on arrival | `not_clean` | high | reservation |
| Stay changes | Late check-out / early check-in | `turnover` | medium | unit |
| Stay changes | Guest wants to stay longer | `extension` | medium | reservation |
| Neighbours | Noise complaint / party | `noise` | high | reservation |
| Money | Compensation claim / broken promise | `compensation` | high | reservation |
| Requests | Pet request | `pets` | medium | reservation |
| Requests | Request for an item (baby cot, high chair, ...) | `item_request` | low | reservation |
| Requests | Unclear request (AI not sure, a person decides) | `unclear` | medium | reservation |
| Requests | Question the AI answers alone | `info` | low | reservation |
| Radar (proactive) | Smart lock battery low before an arrival | `lock_battery` | high | unit |
| Radar (proactive) | Double booking | `double_booking` | urgent | unit |
| Radar (proactive) | Building door code changes | `door_code_change` | high | property |
| Radar (proactive) | We promised something that is broken | `amenity_promise` | medium | reservation |
| Radar (proactive) | Safety devices at end of life | `smoke_eol` | medium | property |
| Radar (proactive) | Key pickup closed on arrival day | `sunday_keys` | medium | reservation |
| Radar (proactive) | Arrivals not charged yet | `unpaid_arrivals` | low | portfolio |
| Radar (proactive) | Sources disagree | `data_conflict` | medium | portfolio |

## Safety

### Emergency: gas, fire, smoke, flooding · `emergency`

danger to people right now: smell of gas, fire or smoke, carbon monoxide, sparks, a burst pipe or flooding

**Starts at** urgent · **scope** unit · **teams** Central Ops, Property Management

**Steps**

1. Safety instructions to the guest at once (leave, 112) _(Baton AI agent)_
2. Call the guest within 5 minutes, stay on the line until everyone is safe _(Central Ops)_
3. On-call PM sends help (gas emergency, plumber, electrician) and informs the owner _(Property Management)_

**The AI may do alone:** Safety instructions first, in the guest's language; 112 for fire brigade, police and ambulance.

**Escalate when:** Always urgent. Anyone hurt or in danger: 112 first, then the on-call PM.

**What the guest sees (tracker):** Safety first → Arbio is calling you → Help is on the way → Safe again

**Never:** Ask the guest to troubleshoot; Make the guest wait for an answer; Talk about money before everyone is safe.

**Knowledge from the data:** The AI never decides that it is safe. A person calls.

**Done when:** Everyone is safe, the cause is fixed, the owner is informed.

_Sources: HOW_WE_WORK: safety first · EU emergency number 112_

### Smoke detector beeping · `smoke_detector`

A smoke detector beeps or chirps.

**Starts at** high · **scope** unit · **teams** Baton AI agent, Property Management, Guest Communication

**Steps**

1. Tell the guest they may twist it off the mount (do not remove the battery) _(Baton AI agent)_
2. Replace it before the next guest (law: it must be back on the ceiling) _(Property Management)_

**The AI may do alone:** Ei Electronics 10-year detectors: battery cannot be changed. Guest may twist it off the ceiling mount to stop the beep..

**Escalate when:** Next guest arrives today → urgent.

**What the guest sees (tracker):** Problem received → Beeping stopped → Detector replaced

**Never:** Leave a flat without a working smoke detector for the next guest.

**Knowledge from the data:** Katharina has 2 spare detectors in the Vienna office (Mariahilfer Straße). All Hofgarten detectors were installed in 2016, 10-year battery: they are all at end of life now.

**Done when:** New detector installed and tested.

_Sources: Knowledge: Hofgarten smoke detectors_

### Bed bugs / pests · `pests`

Bed bugs, cockroaches or mice. The flat cannot be sold until treated.

**Starts at** urgent · **scope** unit · **teams** Guest Communication, Guest Experience, Property Management, Owner, Central Ops, Cleaning partner, Technician

**Steps**

1. Believe the guest, ask for photos, they do not have to stay _(Guest Communication)_
2. Refund remaining nights, hotel costs per limits _(Guest Experience)_
3. Block the flat, relocate the next guests (hold first) _(Central Ops)_
4. Owner first, then pest control (2 visits, 14 days apart) _(Property Management)_
5. No normal cleaning: bag the linen, nothing goes to other flats _(Cleaning partner)_

**The AI may do alone:** Guest does not have to stay; Practical advice: wash clothes at 60°C, check luggage seams.

**Escalate when:** Next guest within 48h → urgent relocation.

**What the guest sees (tracker):** Report received → Refund approved → Done

**Never:** Send in a company before the owner agreed (Stadtbahn); Sell the flat again before the second treatment.

**Knowledge from the data:** Herr Lechner (owner, lives in top 9) had a bad experience with pest control in 2023 and wants to choose the company himself. Call him before anyone enters. Schädlingsfrei Wien: first visit in 2–3 working days, second after 14 days. Mateusz Wójcik arrives tomorrow 11:00 (Sunday, the key kiosk is closed). The Penthouse is free from 29.11 until a new Airbnb booking may land at 14:20.

**Done when:** Guest refunded, flat treated twice, next guests moved.

_Sources: Not in HOW_WE_WORK: written with mentors' practice · Knowledge: Stadtbahn owner · people.json Schädlingsfrei Wien_

## Heating & water

### No heating or hot water (flat's own boiler) · `heating_unit`

Flat has its own gas boiler (Gastherme) and there is no heating or hot water.

**Starts at** high · **scope** reservation · **teams** Baton AI agent, Guest Communication, Property Management, Technician, Owner

**Steps**

1. Guest tries one reset (AI gives the steps from the boiler knowledge entry) _(Baton AI agent)_
2. Second error within the hour: call the technician (weekend: emergency service) _(Property Management)_
3. Child, illness or <17°C: bring extra heaters now _(Property Management)_
4. Repair over 300 EUR or new boiler: owner consent first _(Property Management)_
5. Update the guest every 30 minutes until a time is confirmed _(Guest Communication)_
6. No safe fix tonight + child: decide hotel or move _(Property Management)_
7. Check the flat before the next guest arrives _(Property Management)_

**The AI may do alone:** Boiler reset once (F.28/F.29: hold the flame button 3 s, wait 2 min); Electric heater from the hallway cupboard; Safety: never heat with the oven or gas stove.

**Escalate when:** Child under 3 or illness → urgent; Technician cannot fix today → relocation decision; Fix not confirmed 24h before next arrival → hold replacement.

**What the guest sees (tracker):** Problem received → Technician booked → Repair in progress → Fixed and confirmed

**Never:** Promise a technician time before PM confirmed it; Ask the guest to refill boiler pressure; Offer money before the fix.

**Knowledge from the data:** Lindenhof owner (Frau Weiß) wants a call before any repair over 300 EUR, and is out of office on weekends. Kowalczyk sent an offer for a new boiler (4,380 EUR) on 26.11. This is the 2nd F.28 in Loft 31 this month (Owen Garrity, 11.11.).

**Done when:** Guest confirms heating and hot water work, and was told what happens next.

_Sources: HOW_WE_WORK §7, §11 · Knowledge: Gastherme Vaillant ecoTEC · Property notes Lindenhof_

### Building-wide outage (central heating, hot water, water, power, lift, house door) · `building_outage`

Central heating or hot water of the whole building (or another common system) is down. Not Arbio's system.

**Starts at** high · **scope** building · **teams** Baton AI agent, Guest Communication, Building management, Property Management

**Steps**

1. Danger? If yes: 112 and call the PM lead on duty _(Guest Communication)_
2. Building or only this flat? (neighbours, notice in the staircase, mailbox) _(Baton AI agent)_
3. First message to the guest within 5 minutes saying what happens next _(Baton AI agent)_
4. Call the building management emergency line, log every call _(Property Management)_
5. Tell all guests in the building, including arrivals today _(Guest Communication)_
6. No plan in 60 min: PM lead decides money or move _(Property Management)_
7. End of shift: mark solved / contained / open and hand over _(Guest Communication)_

**The AI may do alone:** Let water run 1 minute (long pipes); Check the ops mailbox for building management notices; Tell every guest in the building, not only the one who wrote.

**Escalate when:** No answer from building management in 15 min → call again; No plan in 60 min → PM lead decides.

**What the guest sees (tracker):** Problem received → Cause found → Building management working → Back and confirmed

**Never:** Touch central heating, hot water, lift or building wiring (not ours); Promise a fix time the building management did not give.

**Knowledge from the data:** Front building Lindenhof: central heating by HV Brandl, emergency line 030 23125 299. Boiler room is locked, we have no key. The owner forwarded HV Brandl's maintenance notice on Fri 18:47. Nobody told the guests.

**Done when:** Building management confirms the system works, every affected guest was told.

_Sources: HOW_WE_WORK §11 · Knowledge: Lindenhof heating and hot water · Email 27.11 18:47 (owner forwarded HV notice)_

## Access

### Guest cannot get into the flat · `access`

Guest stands in front of a door that does not open: apartment smart lock, house door, gate or key box.

**Starts at** urgent · **scope** reservation · **teams** Baton AI agent, Guest Communication, Property Management, Cleaning partner, Technician

**Steps**

1. Danger? (child locked inside, medical) → 112 first _(Baton AI agent)_
2. Read the lock: battery, online, which doors already opened with the code _(Baton AI agent)_
3. Remote open or backup code. Verify identity before any code (2FA) _(Baton AI agent)_
4. Backup key used → job stays open until the key is back _(Cleaning partner)_
5. Still no way in: PM on call with spare keys, locksmith, or move (must be offered) _(Property Management)_
6. Fix the cause (batteries, code sync) _(Property Management)_

**The AI may do alone:** Check device status (battery, reachable, last code entries); Backup key box code, only after identity check; Stay in contact until the guest confirms they are inside.

**Escalate when:** Backup fails → PM on call drives over; No way in within 60 min → move (refund if guest declines).

**What the guest sees (tracker):** Problem received → Identity verified → Backup access sent → You're inside

**Never:** Give any code before the guest's identity is verified; End the conversation before the guest confirms they are inside.

**Knowledge from the data:** Studio 11: keypad blinking red = lock not reached, very often the lock battery (4x AA inside the door). Key box code differs between unit notes (2580) and knowledge (1937). Ask whoever is on site to confirm.

**Done when:** Guest is inside, the cause is fixed, the backup key is back in the box.

_Sources: HOW_WE_WORK §6 · Knowledge: Studio 11 door and keypad · smart_locks.json devices_

### Parking and garage access · `parking`

Guest cannot get into the garage or asks for a parking space.

**Starts at** medium · **scope** reservation · **teams** Baton AI agent, Guest Communication, Central Ops, Building management, FinOps

**Steps**

1. Give entry and remote location from knowledge _(Baton AI agent)_
2. Check the parking calendar, hold before payment link (never book before payment) _(Guest Communication)_
3. Fix the check-in guide if guests get stuck at the gate _(Central Ops)_
4. Unused paid parking → refund on request _(FinOps)_

**The AI may do alone:** Entry, remote location and cold-weather tip from the garage knowledge entry; Street parking info.

**Escalate when:** Spare remote is with the building management, weekdays only.

**What the guest sees (tracker):** Problem received → Instructions sent → Parked

**Never:** Send garage access before the parking payment arrived.

**Knowledge from the data:** Kanalblick garage entry is from Kanalgasse, NOT Am Kanalbogen. Remote: kitchen drawer left of the stove (the guest is outside with the car!). Spare remote only weekdays (HV Sommer).

**Done when:** Guest parked, or parking refunded.

_Sources: HOW_WE_WORK §4 · Knowledge: Kanalblick garage_

## Repairs

### Mould or damp, health concern · `mould`

Visible mould or damp, possibly with a health risk (asthma, children).

**Starts at** high · **scope** unit · **teams** Baton AI agent, Guest Communication, Central Ops, Property Management, Guest Experience, Owner

**Steps**

1. Apologise, never blame the guest, get photos _(Baton AI agent)_
2. Health risk (asthma, children) → offer a move, hold the replacement first _(Guest Communication)_
3. Search: same building → same property → city, same size _(Central Ops)_
4. No flat free → hotel or free cancellation of remaining nights _(Guest Experience)_
5. Inspect and treat, inform the owner in writing _(Property Management)_
6. Block or fix before the next guest _(Property Management)_

**The AI may do alone:** Ask for photos; Health first: doctor on call 116117 (DE), 1450 (AT), emergencies 112.

**Escalate when:** Health symptoms → high/urgent; Guest asked for a deadline → answer before it.

**What the guest sees (tracker):** Problem received → Looking for another place → New place confirmed → Moved and settled

**Never:** Blame the guest for not airing; Share the internal mould history with the guest; Offer a flat before it is held.

**Knowledge from the data:** Garden Flat 02 had mould complaints 03/2025, 01/2026, 10/2026 (15% refund). The owner blames guests and will not pay for a move (be ready for that). The next guests arrive 03.12. The flat should not be sold until it is treated.

**Done when:** Guest is in a healthy place and confirmed it, flat treated or blocked.

_Sources: HOW_WE_WORK §10 · Knowledge: Garden Flat 02 mould history · Unit notes_

### Something in the flat is broken · `broken_item`

An appliance or piece of equipment does not work.

**Starts at** medium · **scope** unit · **teams** Baton AI agent, Guest Communication, Property Management, Technician, Central Ops

**Steps**

1. Remote troubleshooting, write down what was tried _(Baton AI agent)_
2. Repair job: type, description, photos, priority, due date _(Property Management)_
3. PM decides fix / postpone / replace within budget _(Property Management)_
4. Visits during a stay are announced, nobody enters if the guest says no _(Guest Communication)_
5. Fix unit data so the automatic replies stop promising it _(Central Ops)_

**The AI may do alone:** Remote troubleshooting first, write down what was tried; Point to alternatives (dryer, laundromat).

**Escalate when:** Essential item (heating, water, lock) → other playbooks; Over budget → owner consent.

**What the guest sees (tracker):** Problem received → Alternative offered → Repair planned → Fixed

**Never:** Let a technician promise dates or money to the guest.

**Knowledge from the data:** Kanalblick Loft washing machine is out of order since 20.11 (part ordered, ETA unknown), but the automatic reply told the guest there is one this morning.

**Done when:** Item works again or the guest was given a fair alternative and the listing data is correct.

_Sources: HOW_WE_WORK §7 · equipmentAndAmenities status · cleaning_and_repairs.json_

### Wifi / internet does not work · `wifi`

No internet in the flat.

**Starts at** medium · **scope** reservation · **teams** Baton AI agent, Guest Communication, Property Management, Technician, Central Ops

**Steps**

1. Resend wifi name and password _(Baton AI agent)_
2. Router in the flat: restart, re-enter the password _(Baton AI agent)_
3. Check for a provider outage _(Baton AI agent)_
4. Repair job (next working day; Monday on weekends) _(Property Management)_
5. Compensation within limits (work guests, 3+ nights = more urgent) _(Guest Communication)_

**The AI may do alone:** Send the CURRENT wifi name and password (unit profile, not old knowledge); Router restart; Check the provider's outage page; Phone hotspot, nearby café with wifi.

**Escalate when:** Work guest with 3+ nights → high.

**What the guest sees (tracker):** Problem received → Cause found → Being fixed → Back online

**Never:** Send old router instructions.

**Knowledge from the data:** Kanalblick 1.2 got a new FRITZ!Box 5590 Fiber on 15.11 (network KB12-5G). The knowledge entry still describes the old Vodafone Station and network Kanalblick-12. The automatic reply used the old entry.

**Done when:** Guest confirms internet works.

_Sources: HOW_WE_WORK §8 · Unit profile wifiDetails · Knowledge: Kanalblick 1.2 internet_

## Cleaning

### Flat not clean or incomplete on arrival · `not_clean`

Trash, unmade beds, missing towels or dirt on arrival.

**Starts at** high · **scope** reservation · **teams** Baton AI agent, Guest Communication, Cleaning partner, Guest Experience, Property Management

**Steps**

1. Apologise, ask for photos _(Baton AI agent)_
2. Cleaning partner decides: quick clean / move / neither _(Cleaning partner)_
3. Quick clean: give the guest a time, a café tip _(Guest Communication)_
4. Quality check of the job that was marked finished _(Property Management)_
5. Compensation within limits once fixed _(Guest Communication)_

**The AI may do alone:** Ask for photos; Point to spare towels / linen in the flat if the unit data lists them.

**Escalate when:** No quick clean possible → move or cancel with full refund (Guest Experience).

**What the guest sees (tracker):** Problem received → Cleaner on the way → Cleaned → Confirmed by you

**Never:** Ask the guest to wait without saying until when.

**Knowledge from the data:** Unit notes Kanalblick Loft: 5 guests = 5 towel sets, sofa bed made only if more than 4 guests. The cleaner ticked every item at 13:20.

**Done when:** Guest confirms the flat is complete and clean.

_Sources: HOW_WE_WORK §9 · Unit notes_

## Stay changes

### Late check-out / early check-in · `turnover`

Departing guest wants to stay longer on the day, or arriving guest wants to come earlier. Both depend on the cleaning plan.

**Starts at** medium · **scope** unit · **teams** Baton AI agent, Guest Communication, Cleaning partner

**Steps**

1. Read the cleaning job and the next arrival _(Baton AI agent)_
2. Ask the cleaning partner before promising anything _(Cleaning partner)_
3. Answer the same day, also when it is no _(Guest Communication)_
4. If granted: move the cleaning time with the check-out time _(Cleaning partner)_
5. Early check-in: message the guest the moment the cleaner closes the job _(Baton AI agent)_

**The AI may do alone:** Read the cleaning plan: who cleans, when, how long; Same-day arrival? Then late check-out only until the cleaner starts.

**Escalate when:** Same-day arrival and departure: they compete, decide together.

**What the guest sees (tracker):** Request received → Checking the cleaning plan → Answer given

**Never:** Grant a late check-out without moving the cleaning; Leave a guest waiting without a time.

**Knowledge from the data:** Top 7 cleaning takes 3 hours (family flat, dog hair). Sauber & Co: Dario can only start at 12:00 today. HOW_WE_WORK §2 is not settled on whether early check-in is free.

**Done when:** Both guests have an answer, the cleaning job time matches.

_Sources: HOW_WE_WORK §1, §2 · cleaning_and_repairs.json · Unit notes Top 7_

### Guest wants to stay longer · `extension`

Guest asks to extend the stay, maybe in another flat.

**Starts at** medium · **scope** reservation · **teams** Baton AI agent, Guest Communication, Central Ops, Cleaning partner, FinOps

**Steps**

1. Check availability of the same flat _(Baton AI agent)_
2. Not free: offer alternatives with what the guest needs (desk, wifi) _(Central Ops)_
3. Accept on the platform, or book by hand _(Central Ops)_
4. Move / remove the old departure cleaning _(Cleaning partner)_
5. Invoice and payment _(FinOps)_

**The AI may do alone:** Check the calendar of the same flat, then alternatives.

**Escalate when:** Over 30 nights in Austria: contract addendum (ask Katharina).

**What the guest sees (tracker):** Request received → Checking availability → Offer sent → Extension confirmed

**Never:** Promise a price before Central Ops confirmed it; Forget to move the old departure cleaning.

**Knowledge from the data:** Top 3: next guest Laura Bianchi arrives 02.12. Penthouse gets a new Airbnb booking for 29.11–02.12 at 14:20 if nobody holds it. Arjun's current booking is still payment 'pending' (direct, invoice to company).

**Done when:** New dates confirmed, cleaning plan and invoice updated.

_Sources: HOW_WE_WORK §3 · reservations.json · cleaning_and_repairs.json_

## Neighbours

### Noise complaint / party · `noise`

Neighbours or building management complain about noise from our guests.

**Starts at** high · **scope** reservation · **teams** Guest Communication, Property Management, Owner, Building management, Cleaning partner, Guest Experience

**Steps**

1. Message the guests the same day: quiet hours, max guests, no visitors after 22:00 _(Guest Communication)_
2. Statement to the building management _(Property Management)_
3. Call the owner (owners talk only to PM) _(Property Management)_
4. Damage check after check-out, claim on the platform _(Cleaning partner)_

**The AI may do alone:** Quote the house rules, stay polite and firm.

**Escalate when:** Third complaint in a year → owner gets a formal warning (Abmahnung) risk.

**What the guest sees (tracker):** Message received → House rules shared → Done

**Never:** Accuse the guest without facts; Argue about the neighbour.

**Knowledge from the data:** Penthouse: max 4 guests, owner does not want visitors after 22:00, terrace closed Nov–Mar but the door is not locked. Owner asked in June to remove the 2 Bluetooth speakers. They are still there.

**Done when:** Statement sent, owner informed, damage checked after check-out.

_Sources: Email Pichler 28.11 09:41 · Knowledge: Penthouse Top 12 · Hofgarten Hausordnung_

## Money

### Compensation claim / broken promise · `compensation`

Guest asks for money back, often after the stay, sometimes with a review threat.

**Starts at** high · **scope** reservation · **teams** Guest Communication, Guest Experience, FinOps

**Steps**

1. Read the history: severity × duration, what we promised _(Baton AI agent)_
2. Offer within GC limits, or ask Guest Experience _(Guest Communication)_
3. Same amount with or without a review threat _(Guest Communication)_
4. Find why a promise was not kept _(Guest Experience)_

**The AI may do alone:** Look up the full history: what happened, how long, what was promised.

**Escalate when:** Above GC limit → Guest Experience; Very large → senior + Finance.

**What the guest sees (tracker):** Request received → Being reviewed → Offer sent

**Never:** Raise the amount because of a review threat; Promise an amount above your limit.

**Knowledge from the data:** Owen's stay 10.–14.11: one night without heating (F.28), technician next noon. Tomás promised on 12.11 that Guest Experience would get in touch. Nobody did. Today is the last day for his Airbnb review.

**Done when:** Guest got an answer and the money was paid.

_Sources: HOW_WE_WORK rules · conversations.json_

## Requests

### Pet request · `pets`

Guest asks to bring a pet.

**Starts at** medium · **scope** reservation · **teams** Baton AI agent, Guest Communication, Central Ops, FinOps

**Steps**

1. Read maxPetsAllowed and house rules (building may forbid it even if the unit allows) _(Baton AI agent)_
2. Allowed: pet fee via payment link before arrival _(Guest Communication)_
3. Not allowed but the listing said otherwise: free cancellation, fix the listing _(Central Ops)_

**The AI may do alone:** Check unit maxPets and building / owner rules.

**What the guest sees (tracker):** Question received → Answer given

**Never:** Allow a pet the owner's lease forbids.

**Knowledge from the data:** Lindenhof: no pets in the whole building (owner's lease). Booking.com showed 'pets on request' → listing is wrong.

**Done when:** Guest answered, listing fixed.

_Sources: Unit notes · Knowledge: Lindenhof house manual · Knowledge: Top 7 dog and baby cot_

### Request for an item (baby cot, high chair, ...) · `item_request`

Guest asks for an item that may or may not be in the flat or building.

**Starts at** low · **scope** reservation · **teams** Baton AI agent, Guest Communication, Cleaning partner, Property Management

**Steps**

1. Check the flat, then the building (other flats' storage) _(Baton AI agent)_
2. Job for the cleaning partner to bring and set it up _(Cleaning partner)_
3. Not in the building: buy or borrow (PM) _(Property Management)_

**The AI may do alone:** Check the flat's equipment, then the same building's storage.

**Escalate when:** Essential item missing that should be there → Guest Experience (weekdays) / GC (weekends).

**What the guest sees (tracker):** Request received → Arranged → Ready in the flat

**Never:** Promise an item before the job exists.

**Knowledge from the data:** Hofgarten Top 7 has a baby cot in its storage room. Top 3 has none.

**Done when:** Item is in the flat before arrival.

_Sources: HOW_WE_WORK §5 · equipmentAndAmenities_

### Unclear request (AI not sure, a person decides) · `unclear`

The triage's calibrated confidence is too low to pick a playbook. The AI does not guess.

**Starts at** medium · **scope** reservation · **teams** Baton AI agent, Guest Communication

**Steps**

1. Gemini Decision 1 confidence below the threshold: no playbook is started _(Baton AI agent)_
2. Guest gets an honest holding answer with a time _(Baton AI agent)_
3. Colleague reads, picks the playbook, answers _(Guest Communication)_

**The AI may do alone:** Acknowledge, give a time, hand over with the model's top guesses.

**Escalate when:** Danger or health signal above 50% → urgent regardless of confidence.

**What the guest sees (tracker):** Message received → A colleague is on it → Answered

**Never:** Guess a playbook and make promises from it.

**Knowledge from the data:** The copilot shows the model's top guesses and their probabilities.

**Done when:** A colleague answered and, if needed, started the right playbook.

_Sources: Baton addition: calibrated hand-over_

### Question the AI answers alone · `info`

Questions answered from unit data and knowledge entries.

**Starts at** low · **scope** reservation · **teams** Baton AI agent

**Steps**

1. Answer from data, say when unsure, hand over with a brief _(Baton AI agent)_

**The AI may do alone:** Unit data, knowledge marked AI eligible, city notes.

**Escalate when:** Unsure → hand over with the question and what was checked.

**What the guest sees (tracker):** Question received → Answered

**Never:** Guess.

**Done when:** Answered.

_Sources: knowledge.json · units.json_

## Radar (proactive)

### Smart lock battery low before an arrival · `lock_battery`

A battery-powered lock (vendor_b) is low and a guest arrives or stays soon.

**Starts at** high · **scope** unit · **teams** Property Management, Guest Communication

**Steps**

1. Detect battery < 20% with an arrival within 48h _(Baton AI agent)_
2. Change batteries (4x AA inside the door) before the arrival _(Property Management)_
3. Confirm the backup key box code on site while there _(Property Management)_

**Escalate when:** Battery critical or lock unreachable → urgent.

**Never:** Wait for the guest to be locked out.

**Knowledge from the data:** Low battery = keypad blinks red, lock not reached. Very common at night arrivals.

**Done when:** Batteries changed, code confirmed.

_Sources: smart_locks.json · Knowledge: Studio 11_

### Double booking · `double_booking`

Two paid reservations overlap on the same flat.

**Starts at** urgent · **scope** unit · **teams** Central Ops, Guest Communication, Guest Experience, Cleaning partner

**Steps**

1. Check both are real (paid, not cancelled) _(Guest Experience)_
2. Find a replacement in the playbook order and HOLD it _(Central Ops)_
3. Offer one option to the guest who moves, say any downgrade clearly _(Guest Communication)_
4. Move the booking, send new check-in details by hand, fix both cleanings _(Central Ops)_
5. Find why the channel manager let it through _(Central Ops)_

**Escalate when:** Arrival within 48h → urgent; No flat free → guest may cancel unused nights for free.

**What the guest sees (tracker):** Problem found → Alternative offered → Confirmed

**Never:** Cancel within 48h of arrival (platform penalty); Assume no answer is a yes.

**Done when:** Guest confirmed the move, cleanings fixed.

_Sources: HOW_WE_WORK §10_

### Building door code changes · `door_code_change`

Building management announced a new door code (often only by email).

**Starts at** high · **scope** property · **teams** Central Ops, Guest Communication

**Steps**

1. Read the new code and the date from the mailbox _(Baton AI agent)_
2. Update the check-in guide and the knowledge entry _(Central Ops)_
3. Tell every guest who is in the house when the code changes _(Guest Communication)_
4. Check automatic check-in messages for later arrivals _(Central Ops)_

**Escalate when:** Change within 48h → high.

**Never:** Leave guests to find out at the door.

**Done when:** Guide updated, every affected guest told.

_Sources: Email Kanalbogen HV 27.11 · Property notes Kanalblick_

### We promised something that is broken · `amenity_promise`

An automatic reply promised equipment that is out of order.

**Starts at** medium · **scope** reservation · **teams** Guest Communication, Central Ops

**Steps**

1. Tell the guest before arrival, offer an alternative _(Guest Communication)_
2. Fix the data the automatic reply reads _(Central Ops)_

**Done when:** Guest told, data fixed.

_Sources: equipmentAndAmenities · conversations.json_

### Safety devices at end of life · `smoke_eol`

Smoke detectors with a 10-year battery reach their end of life.

**Starts at** medium · **scope** property · **teams** Property Management, Owner

**Steps**

1. Plan replacement for every flat in the property _(Property Management)_
2. Owner consent for the cost _(Property Management)_

**Done when:** All detectors replaced.

_Sources: Knowledge: Hofgarten smoke detectors_

### Key pickup closed on arrival day · `sunday_keys`

Keys are picked up at a shop that is closed on the arrival day.

**Starts at** medium · **scope** reservation · **teams** Property Management, Guest Communication

**Steps**

1. Arrange a handover (owner or field ops) the day before _(Property Management)_
2. Tell the guest how and where _(Guest Communication)_

**Done when:** Guest got the keys.

_Sources: Knowledge: Stadtbahn Studio keys and arrival_

### Arrivals not charged yet · `unpaid_arrivals`

Guests arriving within 72h whose payment is not complete.

**Starts at** low · **scope** portfolio · **teams** FinOps

**Steps**

1. Charge or send a payment link before arrival _(FinOps)_

**Done when:** All charged.

_Sources: reservations.json paymentState_

### Sources disagree · `data_conflict`

The same fact has different values in unit notes and knowledge entries.

**Starts at** medium · **scope** portfolio · **teams** Central Ops, Property Management

**Steps**

1. Confirm on site which value is true _(Property Management)_
2. Fix the stale entry (automatic replies read it) _(Central Ops)_

**Never:** Give a guest a value you know is disputed without saying so.

**Done when:** One value left everywhere.

_Sources: units.json · knowledge.json_
