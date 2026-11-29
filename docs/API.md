# API reference

Base URL in development: `http://localhost:5173` (Vite proxies `/api` to the API on `:8787`). In production one process serves both on `PORT`.

All bodies are JSON. Errors return `{ "error": "message" }` with a 4xx/5xx status. Rate limits apply to every `/api` route.

## Public

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/health` | | `{ ok: true }` |
| GET | `/api/integrations` | | Which partner integrations are live (Gemini models in use, Vonage, Gradium, ClickHouse, optional Tavily), never keys |
| GET | `/api/demo-guests` | | Demo list of reservations (in house, arriving, past) with open case counts |

## Staff authentication (Vonage Verify 2FA)

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/auth/login` | `{ email, password }` | `{ step: "otp", to, channel: "vonage-sms" \| "demo", demoCode? }` and a short-lived `baton_login` cookie. Starts a Vonage verification (SMS, then voice call). `demoCode` only without Vonage keys. |
| POST | `/api/auth/verify` | `{ code }` | `{ ok, name }` and the signed `baton_session` cookie (12 h). Wrong code → 401. |
| GET | `/api/auth/me` | | `{ loggedIn, name?, email? }` |
| POST | `/api/auth/logout` | | `{ ok }` |

## Guest (the reservation id is the guest's link)

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/guest/:rsv` | | The reservation page view: guest, stay, unit, access steps, personal code (near arrival only), messages, case trackers, pending verification |
| GET | `/api/guest/:rsv/stream` | | Server-Sent Events, one event per change |
| POST | `/api/guest/:rsv/message` | `{ text, photo?: { mime, data } }` (`data` = base64 JPEG/PNG/WebP, max 2.5 MB) | `{ reply, caseId, understanding, photo, verify?, view }`. `understanding` holds the Decision 1 triage (case type, confidence, alternatives, signals, urgency). `photo` holds the photo analysis. |
| POST | `/api/guest/:rsv/verify` | `{ code }` | `{ ok, message, view }`: the agent releases what it held back (e.g. the key box code). Wrong code → 401. |
| POST | `/api/guest/:rsv/verify/resend` | | `{ ok, to, demo }` |
| GET | `/api/guest/:rsv/photo/:id` | | The guest's own photo |
| GET | `/api/guest/:rsv/voice-token` | `?lang=en\|de\|fr\|es` | `{ token, expiresAt, voiceId }`: a short-lived Gradium token for one WebSocket |
| POST | `/api/guest/:rsv/tts` | `{ text, lang }` | `audio/wav` (Gradium TTS, non-streaming fallback) |

## Ops (staff session required)

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/ops/state` | | Clock, all cases with tasks, activity feed, radar findings, prevented incidents, stats, replay status, teams |
| GET | `/api/ops/stream` | | Server-Sent Events |
| GET | `/api/ops/case/:id` | | `{ case, copilot, conversations }`. `copilot` = playbook steps, facts with source, conflicts, rules that apply, availability, look-up suggestions, compensation, triage, photos. |
| POST | `/api/ops/case/:id/brief` | | `{ text, source }`: 4-line brief (Gemini 4 Carbon) |
| POST | `/api/ops/case/:id/draft` | `{ resId, instruction? }` | `{ text, translation?, source }`: reply draft in the guest's language |
| POST | `/api/ops/case/:id/assist` | `{ transcript }` | `{ say[], lookups[], warnings[] }`: live call assist |
| POST | `/api/ops/case/:id/send` | `{ resId, text }` | Sends a message to the guest as the logged-in colleague |
| PATCH | `/api/ops/case/:id` | `{ status?, priority?, note? }` | The updated case |
| POST | `/api/ops/case/:id/task` | `{ title, team, assignee?, dueInHours? }` | New work order |
| PATCH | `/api/ops/task/:id` | `{ status?, chosen?, result?, assignee?, blockedReason?, otp? }` | The task. Approving compensation above the Guest Communication limit returns **428** `{ stepUp: true, to, amount }` and sends a Vonage code; repeat with `otp`. |
| POST | `/api/ops/case/:id/own` | | Confirms ownership at shift change |
| GET | `/api/ops/photo/:id` | | Any guest photo |
| GET | `/api/ops/insights` | | Baton time per team, open and overdue work per team, response times, AI share of replies, cases, prevented |
| POST | `/api/ops/handover` | `{ hours }` | `{ counts, summary, items[] }`: shift handover (solved / contained / open), summary by Gemini 4 Neon |
| POST | `/api/ops/lookup` | `{ query, caseId? }` | Optional Tavily results (`disabled: true` without a key, `limited: true` when the free quota is used up) |
| POST | `/api/ops/clock` | `{ action: "play" \| "pause" \| "next" \| "advance" \| "to" \| "reset", minutes?, at?, autoStaff?, speed? }` | Replay status |
| POST | `/api/ops/inbox/catch-up` | | `{ replied }`: the AI answers every guest waiting at 10:00 |
| GET | `/api/ops/playbooks` | | All playbooks, global rules, teams, compensation limits |
| GET | `/api/ops/people` | | Colleagues, technicians, cleaners and whether they have tasks |
| GET | `/api/ops/field/:person` | | That person's work orders (field app) |
| GET | `/api/ops/reservations` | | Calendar per unit incl. holds and blocks |

## External APIs Baton calls

| Partner | Endpoint | Used for | Code |
|---|---|---|---|
| Google Gemini | `GET v1beta/models` | Pick models available to the key | `server/llm.ts` |
| Google Gemini | `POST v1beta/decisions` (model `gemini-decision-1`) | Triage of messages and photos as calibrated probabilities | `server/llm.ts`, `server/agent.ts`, `server/vision.ts` |
| Google Gemini | `POST v1beta/models/{gemini-4-carbon\|gemini-4-neon}:generateContent` | Guest replies, photo captions (multimodal), copilot brief, drafts, live assist, handover | `server/llm.ts` |
| Vonage | `POST /v2/verify`, `POST /v2/verify/{id}`, `DELETE /v2/verify/{id}` | 2FA: staff login, before codes, step-up on money; SMS then voice | `server/integrations/vonage.ts` |
| Gradium | `GET /api/api-keys/token` | Short-lived browser tokens | `server/integrations/gradium.ts` |
| Gradium | `wss /api/speech/asr` | Realtime speech-to-text (browser) | `web/src/lib/voice.ts` |
| Gradium | `wss /api/speech/tts`, `POST /api/speech/tts` | Streaming speech for calls; WAV fallback | `web/src/lib/voice.ts`, `server/integrations/gradium.ts` |
| Tavily | `POST /search` (Bearer key, or header `X-Tavily-Access-Mode: keyless`) | Copilot look-ups; guest agent looks up a laundromat | `server/integrations/tavily.ts` |
| ClickHouse | HTTPS interface: `CREATE DATABASE/TABLE`, `INSERT … FORMAT JSONEachRow`, `SELECT … FORMAT JSON` | Event log (`baton.events`); Insights queries: baton time per team (`leadInFrame` window), events by kind, triage confidence histogram, messages per hour | `server/integrations/clickhouse.ts` |
