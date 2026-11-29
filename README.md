# Baton · from guest problem to fixed

**Every guest problem has one baton. Baton always knows who holds it.**

Built for the Arbio track at BIG BERLIN HACK 2026, on the Arbio data pack (snapshot Sat 28.11.2026 10:00).

Baton covers all three layers of the challenge, plus a fourth one that came out of the data:

| | What it does |
|---|---|
| **1 · Guest agent** | Chat and voice (Gradium) on Arbio's reservation page. Understands any language (Gemini), checks locks, calendars, the cleaning plan and the knowledge base, and solves the case end to end: backup access after an SMS identity check (Vonage), late check-out against the cleaning plan, wifi with the *current* router, laundromat look-ups (Tavily). |
| **2 · Copilot** | For the colleague who takes over: a 4-line brief, the playbook checklist, facts with their source, **conflicts between sources**, rules that apply now, who is on call, a compensation suggestion within limits, a drafted reply in the guest's language with an English translation, web look-ups, and live call assist that listens and suggests while the call is still going. |
| **3 · Cases that manage themselves** | One case, many work orders across teams, with a scope (reservation, unit, building, property, portfolio). **The baton** shows the one team that must act next. Cases rewrite their own work orders when the world changes: a technician's note, a partner delay, a new booking, an email. Every automatic change has a *why*. |
| **4 · Radar** | Reads everything at 10:00 and opens cases nobody reported yet (see below). |

## The playbook is the product

The challenge says: *the system can know everything about a case and still not know the next move.* So the next move is written down, in [`server/playbook/`](server/playbook):

- **[`ontology.ts`](server/playbook/ontology.ts)**: teams and when they work (from `people.json`), SLAs (urgent 15 min, high 2h, medium same working day, low 24h), compensation limits (our assumption, in one place), and 13 global rules (G1–G13) such as *fix first, compensate second*, *a review threat does not change the amount*, *no code before identity is verified*, *check the next arriving guest*.
- **[`playbooks.ts`](server/playbook/playbooks.ts)**: 16 guest case types and 8 proactive ones. Each has steps with the team, what the AI may do alone, escalation triggers, what the guest sees (a short tracker, no more than they need), what nobody may do, tips taken from the data, and the code that turns a concrete situation into work orders.

**The language model never decides what we do or promise.** Gemini understands the message and phrases the reply. The playbook produces the brief: which facts, which promises, which times. That keeps the agent honest (no invented technician times, no money above limits) and makes every decision explainable on the case timeline.

## What the radar finds in the data at 10:00

- **Studio 11 lock battery at 9%**, with a self check-in around 23:30 and only the night phone on duty. The two sources for the backup key box code disagree (2580 vs 1937).
- **A double booking** at Kanalblick 1.2 (Robert, Expedia, booked 26.11 · Mei, Airbnb, booked 12.11, 4–6 Dec). Robert fits Kanalblick Loft exactly, same building, upgrade.
- **The Kanalblick door code changes on 1 Dec**, announced only by email. Guests are in the house when it changes, and the knowledge entry still shows the November code.
- **The owner forwarded a heating shutdown notice** for the Lindenhof front building ("bitte Ihre Gäste informieren"). Nobody told the guests.
- **An automatic reply promised a washing machine** that has been out of order since 20.11.
- **A third noise complaint** for the Penthouse, with one night of the stay left.
- **Every Hofgarten smoke detector is at end of life** (installed 2016, 10-year battery). The beeping in Top 7 is only the first.
- **A Sunday arrival** at Stadtbahn Studio while the key kiosk is closed on Sundays.
- **A promise nobody kept** (Owen, 12.11). The detector cross-checks payment states: Nina's promised refund *was* paid, so it is not flagged.
- **Stale knowledge**: the Kanalblick 1.2 router was replaced on 15.11, but the knowledge entry the automatic reply uses still describes the old one.

## Replay the day

The console has a clock. Press play and every "what can still happen" event from the 14 situations arrives at its time. Guest messages go to the AI agent. Calls, emails, device events and partner updates change the cases.

Events that start with **"If"** fire only when their condition holds in *this* world. Some examples:

- If the batteries were changed in the afternoon, Daniel's midnight lockout never happens.
- If the door code was passed on, Carlos is not stuck outside on 1 Dec.
- If the Penthouse was held for the relocated bed-bug guest, the 14:20 Airbnb booking cannot take it.

Skipped events are counted as **incidents prevented**. Switch **auto-staff** off to watch what happens when nobody acts.

## Side challenges

- **Gemini** (live core path): classifies every guest message into a playbook case, extracts urgency signals (child, health, danger), writes replies in the guest's language, briefs the colleague, drafts replies, and runs live call assist. The model is picked automatically from your key's model list, or set with `GEMINI_MODEL`. See [`server/llm.ts`](server/llm.ts) and [`server/agent.ts`](server/agent.ts).
- **Vonage Verify v2** (2FA): two triggers.
  1. Staff login: password, then an SMS code, then access.
  2. The guest agent is about to reveal a key box code: it sends an SMS code to the phone on the booking, the guest types it in the chat, and the code is checked with Vonage before anything is revealed.

  See [`server/integrations/vonage.ts`](server/integrations/vonage.ts).
- **Gradium** (voice): a guest standing in a cold staircase with 8% battery can just talk. Speech-to-text is a realtime WebSocket from the browser with a short-lived token (the API key stays on the server), and the answer comes back as speech in a matching voice. The copilot uses the same stream for live call assist. See [`web/src/lib/voice.ts`](web/src/lib/voice.ts).
- **Tavily**: the copilot's look-ups (provider outages, emergency pharmacies, family hotels) and the guest agent's own look-ups (a laundromat open on Sunday for the football kits).
- **Aikido / security**:
  - Helmet with a strict CSP, rate limits, and input length limits.
  - HMAC-signed HttpOnly SameSite=Strict session cookies.
  - Timing-safe comparisons for passwords and codes.
  - No secrets in the client; Gradium gets short-lived tokens only.
  - Access codes are only revealed after 2FA.

Every integration has a fallback, so the app runs with an empty `.env`: rule-based language, demo OTP codes shown on screen, browser speech.

## Run it

```bash
npm install
cp .env.example .env      # add the keys you have
npm run dev               # API on :8787, app on :5173
```

Open http://localhost:5173. The staff login is any colleague email from `people.json` (e.g. `lena.hartmann@arbio.example`) with password `arbio-demo`, then the SMS code.

Production: `npm run build && npm start` (one process serves the API and the app on `PORT`).

## A 3-minute demo

1. **Landing → Radar.** The radar has already found 12 problems in the data that no guest has reported yet.
2. **Ops console.** At 10:00, 11 guests are waiting. Press *Let the AI answer all*. Open *No heating · Loft 31* and walk through the baton, the work orders (with the owner-consent rule and the next-guest check), and the copilot (brief, conflicts, compensation, rules).
3. **Guest view → Daniel Okafor** (Studio 11). Tap *"The door does not open…"*. The agent reads the lock (9% battery), asks for the SMS code, and releases the newest key box code with the location. Every step appears on the case.
4. **Replay.** Press play with auto-staff on. Watch the turnover case re-plan itself when the cleaner is delayed, the wifi repair cancel itself when the provider outage is found, and the Penthouse hold block the 14:20 Airbnb booking. Then open *Incidents that did not happen*.
5. **Board.** Every open case sits with exactly one team. Switch to *Work orders* to see what each team still has to do.

## Structure

```
server/
  index.ts            API, auth with 2FA, SSE live updates, play loop
  store.ts            the data pack as a world (layer inheritance, Berlin time)
  engine.ts           cases, tasks, baton, guest tracker, timeline with "why"
  playbook/           ontology + playbooks  ← the knowledge
  agent.ts            layer 1: understand → playbook → reply
  copilot.ts          layer 2: brief, draft, live assist
  radar.ts            proactive detectors + 10:00 inbox triage
  replay.ts           situations as timed events, "If" conditions, auto-staff
  facts.ts            facts with provenance, conflict detection
  availability.ts     calendar, relocation search in HOW_WE_WORK order
  integrations/       vonage, tavily, gradium
web/src/
  pages/GuestPage.tsx Arbio reservation page + chat/voice sheet
  pages/ops/*         cases + copilot, board, radar, replay, playbook, field app
data/                 the Arbio data pack (invented data)
```

All data is invented (Arbio data pack). Fonts: Inter Tight and DM Mono stand in for Arbio's licensed faces.
