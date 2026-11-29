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
- **[`playbooks.ts`](server/playbook/playbooks.ts)**: 19 guest case types (including the safety-first emergency playbook) and 8 proactive ones (full reference: [docs/PLAYBOOK.md](docs/PLAYBOOK.md)). Each has steps with the team, what the AI may do alone, escalation triggers, what the guest sees (a short tracker, no more than they need), what nobody may do, tips taken from the data, and the code that turns a concrete situation into work orders.

**The language model never decides what we do or promise.** Gemini understands the message and phrases the reply. The playbook produces the brief: which facts, which promises, which times. That keeps the agent honest (no invented technician times, no money above limits) and makes every decision explainable on the case timeline.

## Any guest, not only the scripted ones

The 14 situations in the data pack each have a detailed playbook run (their flat, their owner, their history). Every other guest, or a scripted guest asking something new, gets the **general** version of the same playbook: the right team, priority and due time, and a reply that only says what is true for them. Danger beats everything: a smell of gas, fire, smoke, carbon monoxide, sparks or flooding starts the **emergency** playbook for anyone (safety steps in the guest's language, a person calls within 5 minutes, the on-call PM sends help). We tested 16 problems that are not in the data, in four languages.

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
  - **Gemini 4 Carbon** also runs the live copilot (case brief, drafted replies with translation, live call assist): everything a colleague waits for comes back in about 3–5 s.
  - **Gemini 4 Neon** writes the end-of-shift handover, where depth matters more than speed.
  - Models are picked automatically from your key's model list (overridable via `GEMINI_DECISION_MODEL`, `GEMINI_FAST_MODEL`, `GEMINI_MODEL`); without Gemini 4 access it falls back to the newest flash models, then to rules.
- **Vonage Verify v2** (2FA): three triggers, each with delivery, verification and an access granted / denied result.
  1. Staff login: password, then an SMS code, then access.
  2. The guest agent is about to reveal a key box code: it sends an SMS code to the phone on the booking; the guest types it, or on a call simply **reads it out loud**. If the SMS is not entered within 60 s, Vonage **calls** and reads the code (for the guest in a dark staircase with 8% battery).
  3. **Step-up** when a colleague approves compensation above Guest Communication's limit: a fresh code at the moment of approval, logged on the case.

  See [`server/integrations/vonage.ts`](server/integrations/vonage.ts).
- **Gradium** (voice): **Call Arbio** is a hands-free phone call in the browser. The microphone streams to Gradium's realtime STT WebSocket (short-lived token, the API key stays on the server), turn-taking uses Gradium's voice-activity signal, the reply streams back through Gradium's TTS WebSocket (first audio in ~0.3 s, played chunk by chunk), and the guest can **interrupt** the AI just by talking. The voice matches the guest's language. The copilot uses the same stream for live call assist. See [`web/src/lib/voice.ts`](web/src/lib/voice.ts).
- **ClickHouse** (Layer 3 analytics): every case change, baton hand-over, message, Decision 1 triage and prevented incident is streamed into `baton.events` (MergeTree, batched JSONEachRow over HTTPS). Insights asks ClickHouse who held the baton and for how long (a `leadInFrame` window over each case's hand-overs), who answered guests hour by hour (AI agent or colleague, in Berlin time) and how sure the AI was. The queries return in about 60–80 ms. Each world reset gets its own `run_id`. See [`server/integrations/clickhouse.ts`](server/integrations/clickhouse.ts).
- **Aikido / security**:
  - `npm audit`: **0 vulnerabilities** (dependencies pinned to exact, patched versions).
  - Helmet with a strict CSP, rate limits, and input length limits (64 kB JSON; only the photo route takes up to 4 MB, images checked by type and size, served only to their owner or staff).
  - HMAC-signed HttpOnly SameSite=Strict session cookies.
  - Timing-safe comparisons for passwords and codes.
  - No secrets in the client; Gradium gets short-lived tokens only.
  - Access codes are only revealed after 2FA.

Every integration has a fallback, so the app runs with an empty `.env`: rule-based language, demo OTP codes shown on screen, browser speech.

## Partner technologies

| Partner | What it does in Baton | Where |
|---|---|---|
| **Google Gemini** | **Decision 1** triages every message and photo (calibrated probabilities); **Gemini 4 Carbon** writes guest replies, photo captions and the live copilot (brief, drafts, call assist); **Gemini 4 Neon** writes the shift handover | `server/llm.ts`, `server/agent.ts`, `server/vision.ts`, `server/copilot.ts` |
| **Vonage** | Verify v2 2FA: staff login, before any door / key box code, step-up on compensation above limits; SMS first, then a voice call | `server/integrations/vonage.ts` |
| **Gradium** | Realtime speech-to-text and streaming text-to-speech for the hands-free **Call Arbio** line and live call assist | `web/src/lib/voice.ts`, `server/integrations/gradium.ts` |
| **Aikido** | Security scan of this repository; dependencies pinned and patched (`npm audit`: 0) | whole repo |
| **ClickHouse** | Event log of every case change, baton hand-over, guest message and Decision 1 triage (batched JSONEachRow over HTTPS). Insights computes baton time per team with window functions, replies per hour (AI vs colleague) and the triage-confidence distribution in ClickHouse. Live when `CLICKHOUSE_URL` is set | `server/integrations/clickhouse.ts` |

Optional, not claimed: **Tavily** web look-ups for the copilot (provider outages, pharmacies, hotels) are built in [`server/integrations/tavily.ts`](server/integrations/tavily.ts) and switch on with `TAVILY_API_KEY`. Without a key the panel says so and nothing else changes.

## Setup and installation

**Requirements:** Node.js 22 or newer (developed on Node 24), npm 10+, a modern browser (Chrome or Edge recommended for voice). Works on Windows, macOS and Linux.

```bash
git clone https://github.com/dhruve-kiyawat/arbio_final.git
cd arbio_final
npm install
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
npm run dev                 # API on :8787, app on http://localhost:5173
```

1. Open **http://localhost:5173** and start with **Watch it live** (`/live`): the guest's phone and the team's screen side by side. Type any problem as a guest.
2. **Guest view:** pick a guest, open *Get help*, chat, send a photo, or press **Call Arbio**.
3. **Ops console:** log in with any colleague email from `data/people.json` (for example `lena.hartmann@arbio.example`) and the password `arbio-demo`. Then enter the SMS code. Without Vonage keys the code is shown on screen, clearly labelled as demo mode.

**Production build:** `npm run build && npm start` (one process serves the API and the built app on `PORT`).

### Deploy (Render)

Baton keeps the live Saturday in memory and runs a background clock, so it runs as one always-on Node process (not as serverless functions). [`render.yaml`](render.yaml) sets this up on Render's free plan:

1. Render → **New → Blueprint** → pick this repository.
2. Paste the values Render asks for from your `.env` (Gemini, Vonage, Gradium, ClickHouse). `SESSION_SECRET` is generated for you.
3. Deploy. Health check: `/api/health`.

The public demo leaves the 2FA phone numbers out, so verification codes appear on screen and anyone can try the staff login and the guest lockout. Set `STAFF_2FA_PHONE` / `GUEST_2FA_PHONE` to send real SMS. The free plan sleeps after 15 minutes without visits; the first request wakes it in about a minute, and the world starts again at Saturday 10:00.

**Without any keys** everything still runs: rule-based understanding, demo 2FA codes, browser speech. Add keys to light up each partner.

### Environment variables (`.env`)

| Variable | Needed for | Notes |
|---|---|---|
| `GEMINI_API_KEY` | Gemini (triage, replies, copilot) | Models are picked automatically: `gemini-decision-1`, `gemini-4-carbon`, `gemini-4-neon` when available, else the newest flash models |
| `GEMINI_DECISION_MODEL`, `GEMINI_FAST_MODEL`, `GEMINI_MODEL` | optional | Override the triage / reply / copilot model |
| `TRIAGE_MIN_CONFIDENCE` | optional (default `0.4`) | Below this calibrated confidence a person decides |
| `VONAGE_API_KEY`, `VONAGE_API_SECRET` | Vonage 2FA | Verify v2 with Basic auth |
| `STAFF_2FA_PHONE`, `GUEST_2FA_PHONE` | Vonage 2FA | E.164 without `+`, e.g. `4915112345678` (the data pack's numbers are fake). On a Vonage trial these must be verified test numbers |
| `VONAGE_VOICE_FALLBACK` | optional (default `1`) | `0` = SMS only, no voice call |
| `GRADIUM_API_KEY` | Voice | The browser only ever gets short-lived tokens |
| `TAVILY_API_KEY` | Optional look-ups | Without it the look-up panel is off |
| `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE` | Event log + Insights | ClickHouse Cloud: Connect → HTTPS endpoint (port 8443). Database and table are created on start |
| `STAFF_PASSWORD` | Login | Default `arbio-demo` (demo only) |
| `SESSION_SECRET` | Production | Signs the session cookie |
| `API_PORT` / `PORT` | optional | Dev API port (8787) / production port |
| `LLM_DEBUG` | optional | `1` logs every model call with its latency |

### Useful scripts

| Command | What it does |
|---|---|
| `npm run dev` | API (tsx watch) + Vite dev server |
| `npm run build` / `npm start` | Production build / serve |
| `npm run typecheck` | TypeScript check of server and web |
| `npm run docs` | Regenerates [docs/PLAYBOOK.md](docs/PLAYBOOK.md) from the playbook code |

## Tech stack

- **Server:** Node.js 24, TypeScript 5.7 run with tsx 4.23, Express 4.22, Helmet 8, express-rate-limit 7.5, dotenv. No database: the data pack is loaded into memory and can be reset to the 10:00 snapshot.
- **Web:** React 18.3, React Router 7.18, Vite 6.4, lucide-react icons, plain CSS design tokens in Arbio's visual language (Inter Tight, DM Mono, lime `#ddf299`).
- **Realtime:** Server-Sent Events for live updates; WebSockets from the browser to Gradium for voice.
- **AI and partner APIs:** listed in [docs/API.md](docs/API.md#external-apis-baton-calls).

## Documentation

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System diagram, data model, a guest message end to end, components, radar detectors, replay engine, security, assumptions |
| [docs/API.md](docs/API.md) | Every REST endpoint (guest, staff, auth) and every external API we call |
| [docs/PLAYBOOK.md](docs/PLAYBOOK.md) | All 27 case types and 13 rules, generated from the code |

## Troubleshooting

- **Port 5173 in use:** Vite picks the next free port and prints it. The API always uses 8787 in dev.
- **Voice does nothing:** the browser needs microphone permission, and only `localhost` or HTTPS can use the microphone. Without `GRADIUM_API_KEY` the browser's own speech recognition is used (Chrome / Edge).
- **No SMS arrives:** check `STAFF_2FA_PHONE` / `GUEST_2FA_PHONE` (no `+`). On a Vonage trial the number must be registered as a test number. Leave them empty for on-screen demo codes.
- **Slow replies:** set `LLM_DEBUG=1` to see per-call latency. Guest replies use the fast model with low thinking; if your key lacks Gemini 4, the newest flash-lite is used.
- **Start over:** the ⟲ button in the ops top bar resets the world to Saturday 10:00.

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
  integrations/       vonage, gradium, clickhouse, tavily (optional)
web/src/
  pages/GuestPage.tsx Arbio reservation page + chat/voice sheet
  pages/ops/*         cases + copilot, board, radar, replay, insights, playbook, field app
  lib/voice.ts        Gradium realtime STT + streaming TTS with barge-in
web/public/demo/      four demo guest photos (generated; the pack describes photos in words)
data/                 the Arbio data pack (invented data)
docs/                 architecture, API, playbook reference, screenshots
scripts/              docs generator
```

## How we checked it

- `npm run typecheck` and `npm run build` pass. `npm audit` reports 0 vulnerabilities.
- A full replay (Saturday 10:00 → Sunday 12:00) with live Gemini models finished with no errors: 15 "If" incidents prevented, every waiting guest answered.
- Gradium round trip: our own TTS audio streamed into the realtime STT came back word for word.
- Vonage: credentials checked against the API, login 2FA delivered by SMS, step-up rejects wrong codes and accepts the right one.

## Credits

- Data: the [Arbio BBH 2026 data pack](https://github.com/Namainchick/arbio-bbh-2026). All people, flats and messages in it are invented.
- Visual language from Arbio's guest reservation page mock. Inter Tight and DM Mono (Google Fonts) stand in for Arbio's licensed faces.
- Built at BIG BERLIN HACK 2026. Released under the MIT licence (see [LICENSE](LICENSE)).
