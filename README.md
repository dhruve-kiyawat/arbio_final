# Baton · from guest problem to fixed

**Every guest problem has one baton. Baton always knows who holds it.**

Built for the Arbio track at BIG BERLIN HACK 2026, on the Arbio data pack (snapshot Sat 28.11.2026 10:00).

Baton covers all three layers of the challenge, plus a fourth one that came out of the data:

| | What it does |
|---|---|
| **1 · Guest agent** | Chat, photos and a hands-free **Call Arbio** voice line on Arbio's reservation page. Every message is triaged by **Gemini Decision 1** as calibrated probabilities (below 40% confidence a person decides, the AI never guesses). It checks locks, calendars, the cleaning plan and the knowledge base, and solves the case end to end: backup access after an SMS identity check (Vonage, with a voice-call fallback), late check-out against the cleaning plan, wifi with the *current* router. Photos (mould, bites, a boiler error) are read by Decision 1 + Gemini 4 and can open and escalate the right case on their own. |
| **2 · Copilot** | For the colleague who takes over: a 4-line brief, the **triage bars** (why the AI did what it did), photo analysis, the playbook checklist, facts with their source, **conflicts between sources**, rules that apply now, who is on call, a compensation suggestion within limits, a drafted reply in the guest's language with an English translation, web look-ups, and live call assist that listens and suggests while the call is still going. |
| **3 · Cases that manage themselves** | One case, many work orders across teams, with a scope (reservation, unit, building, property, portfolio). **The baton** shows the one team that must act next. Cases rewrite their own work orders when the world changes: a technician's note, a partner delay, a new booking, an email. A decision ("hotel tonight") creates the work that follows from it. Every automatic change has a *why*. |
| **4 · Radar** | Reads everything at 10:00 and opens cases nobody reported yet (see below). |
| **5 · Monday** | Insights (who held the baton and for how long, how long guests waited, the AI's share of replies, incidents prevented) and the **shift handover** HOW_WE_WORK §11.6 asks for: every case solved / contained / open, written by Gemini 4, and the next team confirms it owns each case. |

### What it looks like

**The guest (customer-facing UI)**: Arbio's reservation page, phone first, with a live tracker of their case, chat with photos, and a hands-free voice call.

<p>
<img src="docs/screens/guest-home.png" alt="Reservation page with a live case tracker" width="220">
<img src="docs/screens/guest-photo-chat.png" alt="Chat: a mould photo and the AI's reply describing it" width="220">
<img src="docs/screens/guest-otp-chat.png" alt="Lockout: the AI explains the lock battery and asks for the SMS code" width="220">
<img src="docs/screens/guest-call.png" alt="Call Arbio: hands-free voice with live captions" width="220">
</p>

**The colleague (ops console)**: case list, the baton, work orders, and the copilot with Decision 1's triage bars and the photo analysis.

<img src="docs/screens/ops-case-mould.png" alt="Ops console with the mould case and the copilot">

| Board: who holds the baton | Insights and shift handover | Replay of the day |
|---|---|---|
| <img src="docs/screens/ops-board-pm.png" alt="Baton board"> | <img src="docs/screens/ops-insights.png" alt="Insights"> | <img src="docs/screens/ops-replay.png" alt="Replay"> |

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

- **Gemini** (live core path, three models, one job each, see [`server/llm.ts`](server/llm.ts)):
  - **Gemini Decision 1** triages every guest message in about 0.3 s: playbook, language, urgency (0–3), mood and 10 yes/no signals (danger, child, health, wants to move, wants money back, says it's fixed …) as calibrated probabilities. Calibration is used as policy: below 40% confidence the case goes to a person with the model's top three guesses. It also reads photos (what, how severe, health risk, does it match the text).
  - **Gemini 4 Carbon** writes every guest reply (about 2–3 s) in the guest's language, using only the facts and promises in the playbook brief, and captions photos.
  - **Gemini 4 Neon** runs the copilot: case brief, drafted replies with translation, live call assist, the shift handover.
  - Models are picked automatically from your key's model list (overridable via `GEMINI_DECISION_MODEL`, `GEMINI_FAST_MODEL`, `GEMINI_MODEL`); without Gemini 4 access it falls back to the newest flash models, then to rules.
- **Vonage Verify v2** (2FA): three triggers, each with delivery, verification and an access granted / denied result.
  1. Staff login: password, then an SMS code, then access.
  2. The guest agent is about to reveal a key box code: it sends an SMS code to the phone on the booking; the guest types it, or on a call simply **reads it out loud**. If the SMS is not entered within 60 s, Vonage **calls** and reads the code (for the guest in a dark staircase with 8% battery).
  3. **Step-up** when a colleague approves compensation above Guest Communication's limit: a fresh code at the moment of approval, logged on the case.

  See [`server/integrations/vonage.ts`](server/integrations/vonage.ts).
- **Gradium** (voice): **Call Arbio** is a hands-free phone call in the browser. The microphone streams to Gradium's realtime STT WebSocket (short-lived token, the API key stays on the server), turn-taking uses Gradium's voice-activity signal, the reply streams back through Gradium's TTS WebSocket (first audio in ~0.3 s, played chunk by chunk), and the guest can **interrupt** the AI just by talking. The voice matches the guest's language. The copilot uses the same stream for live call assist. See [`web/src/lib/voice.ts`](web/src/lib/voice.ts).
- **Tavily**: the copilot's look-ups (provider outages, emergency pharmacies, family hotels) and the guest agent's own look-ups (a laundromat open on Sunday for the football kits).
- **Aikido / security**:
  - `npm audit`: **0 vulnerabilities** (dependencies pinned to exact, patched versions).
  - Helmet with a strict CSP, rate limits, and input length limits (64 kB JSON; only the photo route takes up to 4 MB, images checked by type and size, served only to their owner or staff).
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
2. **Ops console.** At 10:00, 11 guests are waiting. Press *Let the AI answer all* (all answered in ~2 s, each in their own language). Open *No heating · Loft 31* and walk through the baton, the work orders (owner-consent rule, next-guest check), and the copilot.
3. **Guest view → Daniel Okafor** (Studio 11). Press **Call Arbio** and say *"The door doesn't open, the keypad blinks red."* The agent reads the lock (9% battery), sends the SMS code, Daniel reads it out loud, and gets the newest key box code with the location.
4. **Guest view → Camille Moreau.** Tap *Send the mould photo*. Decision 1 + Gemini 4 rate it (mould 98%, severity 2.7/3, health risk 93%), the case escalates, the reply says what we see. In the console the copilot shows the triage bars and the photo analysis.
5. **Replay.** Press play with auto-staff on. Watch the turnover case re-plan itself when the cleaner is delayed, the wifi repair cancel itself when the provider outage is found, and the Penthouse hold block the 14:20 Airbnb booking. Then open *Incidents that did not happen*.
6. **Insights → Prepare handover.** Who held the baton and for how long, and the end-of-shift handover with "Confirm I own it".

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
  vision.ts           guest photos: Decision 1 questions + Gemini 4 caption
  insights.ts         baton analytics and the shift handover
  availability.ts     calendar, relocation search in HOW_WE_WORK order
  integrations/       vonage, tavily, gradium
web/src/
  pages/GuestPage.tsx Arbio reservation page + chat/voice sheet
  pages/ops/*         cases + copilot, board, radar, replay, playbook, field app
data/                 the Arbio data pack (invented data)
```

All data is invented (Arbio data pack). Fonts: Inter Tight and DM Mono stand in for Arbio's licensed faces.
