# Architecture

Baton is one Node.js process (API + realtime updates) and one React app. It loads the Arbio data pack as a **world** (the 10:00 snapshot) and adds what the pack deliberately leaves out: cases, work orders, the baton, and the playbook that decides what to do.

```mermaid
flowchart LR
  subgraph Guest["Guest (phone)"]
    GP["Reservation page<br/>chat · photos · Call Arbio"]
  end
  subgraph Staff["Arbio colleague"]
    OPS["Ops console<br/>cases · copilot · board · radar · replay · insights"]
    FIELD["Field app<br/>cleaners · technicians · PM"]
  end
  subgraph Server["Baton server (Node.js / Express)"]
    AG["Guest agent<br/>agent.ts"]
    VIS["Photo triage<br/>vision.ts"]
    PB["Playbook<br/>playbook/*.ts"]
    EN["Case engine<br/>engine.ts"]
    RAD["Radar<br/>radar.ts"]
    REP["Replay + auto-staff<br/>replay.ts"]
    CP["Copilot<br/>copilot.ts"]
    INS["Insights + handover<br/>insights.ts"]
    W[("World<br/>data pack + cases + tasks")]
  end
  subgraph Partners["Partner APIs"]
    DEC["Gemini Decision 1"]
    G4["Gemini 4 Carbon / Neon"]
    VON["Vonage Verify v2"]
    GRA["Gradium STT / TTS"]
    TAV["Tavily"]
  end
  GP -- REST + SSE --> AG
  GP -- "WebSocket (short-lived token)" --> GRA
  OPS -- REST + SSE --> CP
  OPS --> EN
  FIELD --> EN
  AG --> DEC
  AG --> G4
  VIS --> DEC
  VIS --> G4
  AG --> VIS
  AG --> PB --> EN --> W
  AG --> VON
  RAD --> W
  REP --> AG
  REP --> EN
  CP --> G4
  CP --> TAV
  AG --> TAV
  INS --> W
```

## The one design rule

**The language model never decides what we do or promise.**

1. **Understand**: Gemini Decision 1 turns the message (and any photo) into calibrated probabilities.
2. **Decide**: the playbook turns that into work orders for teams and a *brief*, the exact facts and promises the reply may contain.
3. **Phrase**: Gemini 4 writes the reply from the brief only, in the guest's language.

So the agent cannot invent a technician time, a refund amount or a door code. Every automatic change is written to the case timeline with a `why`.

## Data model (`server/types.ts`)

| Object | What it is |
|---|---|
| **World** | The data pack (units, properties, reservations, conversations, knowledge, people, cleaning plan, locks, emails, situations) plus `cases`, `tasks`, `activity`, the simulated clock and the replay state. Resettable to the 10:00 snapshot. |
| **Case** | One guest problem or one proactive finding. Has a playbook `type`, `priority` with an SLA, `status` (open → in progress → waiting → fixed → closed), a **scope**, the **baton**, `flags`, `conflicts` between sources, a `timeline`, a `guest` tracker and `facts` (triage, photos, compensation, baton log). |
| **Scope** | `reservation`, `unit`, `building`, `property` or `portfolio`, plus the units and reservations it covers. One case can touch several reservations (a turnover, a building outage, a door code change). |
| **Task** (work order) | Belongs to a case and a team (`guest_comm`, `pm`, `cleaning`, `technician`, `guest_experience`, `central_ops`, `finops`, `owner`, `building_mgmt`, `guest`), optionally a person, a due time, a `rule` id (which playbook rule created it), machine `tags`, and decision `options`. |
| **Baton** | Computed from the open tasks: the team (and person) that must act next, why, and by when. Every hand-over is logged for the baton analytics. |
| **Guest tracker** | The few steps the guest sees (e.g. Problem received → Technician booked → Repair in progress → Fixed). Never internal detail. |

## A guest message, end to end

```mermaid
sequenceDiagram
  participant G as Guest
  participant A as Agent (agent.ts)
  participant V as Vision (vision.ts)
  participant D as Gemini Decision 1
  participant P as Playbook + engine
  participant C as Gemini 4 Carbon
  participant Vo as Vonage Verify
  G->>A: message (+ optional photo)
  opt photo
    A->>V: analyse
    V->>D: kind, severity, health risk, matches text
    V->>C: one-line caption
  end
  A->>D: triage: playbook, language, urgency, mood, 10 yes/no signals
  alt confidence < 0.40
    A->>P: open "unclear" case, a person decides (top 3 guesses shown)
  else open case exists
    A->>P: follow-up (move / refund / fixed / news)
  else
    A->>P: open playbook case → tasks per team, brief, guest tracker
  end
  opt code would be revealed
    A->>Vo: start verification (SMS, then voice call)
  end
  A->>C: write reply from the brief, in the guest's language
  A-->>G: reply (+ "confirm it is you" if 2FA is pending)
```

## Components

| File | Responsibility |
|---|---|
| `server/store.ts` | Loads the data pack, resolves layer inheritance (city → property → building → unit, unit values win), Berlin-time helpers, lookups. |
| `server/engine.ts` | Case and task primitives: open cases, add and change tasks, recompute the baton, escalate, guest tracker, timeline with reasons. |
| `server/playbook/ontology.ts` | Teams and their hours (from `people.json`), SLAs, compensation limits, the 13 global rules. |
| `server/playbook/playbooks.ts` | Case types: steps, teams, escalation, guardrails, and the code that turns a situation into work orders. Generated reference: [PLAYBOOK.md](PLAYBOOK.md). |
| `server/agent.ts` | Layer 1: triage → routing (follow-up vs new case vs unsure) → playbook → reply; 2FA before codes; proactive updates (rule G11). |
| `server/vision.ts` | Photo triage with Decision 1 (image input) + Gemini 4 caption. |
| `server/copilot.ts` | Layer 2: brief, facts with source, conflicts, applicable rules, availability, drafted reply with translation, live call assist. |
| `server/radar.ts` | Proactive detectors + the 10:00 inbox triage (see below). |
| `server/replay.ts` | Plays the 14 situations' timed events; evaluates the "If…" conditions; auto-staff simulates colleagues. |
| `server/insights.ts` | Baton time per team, response times, AI share, shift handover (solved / contained / open) and ownership confirmation. |
| `server/facts.ts` | Facts with provenance (key box codes, wifi) and conflict detection between sources. |
| `server/availability.ts` | Calendar, free windows, relocation search in the order HOW_WE_WORK §10 prescribes, double-booking detection. |
| `server/llm.ts` | Gemini client: model auto-selection, Decisions API, text, JSON, multimodal; low thinking for speed; fallbacks. |
| `server/integrations/*` | Vonage Verify v2, Tavily search, Gradium tokens and TTS. |
| `web/src/pages/GuestPage.tsx` | Customer-facing UI: reservation page, help chat, photo upload, Call Arbio. |
| `web/src/lib/voice.ts` | Gradium realtime STT over WebSocket, streaming TTS with barge-in, browser speech fallback. |
| `web/src/pages/ops/*` | Ops console: cases + copilot, board, radar, replay, insights, playbook explorer, field app. |

## Radar detectors (`server/radar.ts`)

Each detector reads raw data, opens a case with work orders, and shows its evidence with the source file.

| Detector | Reads | Example from the pack |
|---|---|---|
| Lock battery before an arrival | `smart_locks.json`, reservations | Studio 11 lock at 9%, self check-in at 23:30 |
| Double booking | reservations (overlaps, both paid) | Kanalblick 1.2, Robert (Expedia) vs Mei (Airbnb), 4–6 Dec |
| Door code change | ops mailbox + knowledge | New Kanalblick code from 1 Dec, knowledge still shows November's |
| Building notice | ops mailbox | Owner forwarded a heating shutdown "please tell your guests" |
| Promised but broken amenity | automatic replies vs equipment status | Washing machine promised, out of order since 20.11 |
| Noise complaint | ops mailbox | Third complaint this year for the Penthouse |
| Safety device end of life | knowledge (install year, battery life) | All Hofgarten smoke detectors, 2016 + 10 years |
| Key pickup closed | knowledge (opening days) vs arrival day | Sunday arrival at Stadtbahn, kiosk closed |
| Unpaid arrivals | `paymentState` | Stays arriving uncharged |
| Broken promise | staff messages vs later activity and payment state | Owen promised a follow-up; Nina's promised refund *was* paid, so not flagged |
| Sources disagree | unit notes vs knowledge | Key box 2580 vs 1937; old router in knowledge |

## Replay and "incidents prevented" (`server/replay.ts`)

- All `whatCanStillHappen` events of the 14 situations are sorted by time and played on a simulated clock (Saturday 10:00 onwards).
- Guest messages go through the real agent.
- Calls, emails, device events and partner updates have handlers that change the world and the cases. For example, a technician note blocks the repair task and triggers the relocation decision.
- Events phrased "If…" have a **condition** evaluated against the current world (was the owner contacted, were the batteries changed, was the door code passed on). If the condition is false, the event is skipped and, when Baton's own action prevented it, counted as **prevented**.
- **Auto-staff** simulates colleagues completing their tasks at the due time, picking the first decision option. Switch it off to see what happens when nobody acts.

## Event log in ClickHouse (`server/integrations/clickhouse.ts`)

When `CLICKHOUSE_URL` is set, every timeline entry, baton hand-over, guest / AI / staff message, Decision 1 triage and prevented incident is queued and inserted in batches (JSONEachRow, every 1.5 s) into `baton.events`. The table is a `MergeTree` ordered by `(run_id, sim_ts, seq)`, with a fresh `run_id` per world reset.

The Insights page then asks ClickHouse:
- baton time per team, from the hand-over events with `leadInFrame` over `PARTITION BY case_id`
- the distribution of triage confidence
- events by kind
- messages per hour

Without ClickHouse the same baton numbers come from memory.

## Realtime

- Server-Sent Events push a version number on every change; screens refetch what they show.
- Voice goes browser → Gradium directly, over WebSockets authorised by short-lived tokens that the server mints (`/api/guest/:rsv/voice-token`).

## Security

| Area | Measure |
|---|---|
| Dependencies | Pinned exact versions; `npm audit`: 0 vulnerabilities |
| Headers | Helmet with a strict Content Security Policy (self + Google Fonts + Gradium WebSocket) |
| Abuse | Rate limits on all API routes, stricter on auth and guest messages; input length limits; 64 kB JSON except the photo route (4 MB, type- and size-checked) |
| Staff access | Password + Vonage Verify 2FA; HMAC-signed HttpOnly SameSite=Strict session cookies; timing-safe comparisons |
| Guest secrets | Door / key box codes only after 2FA; photos only served to their owner or staff |
| Keys | Never sent to the browser; Gradium uses short-lived tokens; `.env` is git-ignored and the history was checked |

## Assumptions and limits

- State is in memory (the hackathon world resets to the 10:00 snapshot); a production version would persist cases and tasks.
- Compensation limits are our documented assumption (`ontology.ts`), not Arbio policy.
- Phone numbers in the data pack are fake: 2FA goes to the numbers set in `.env`.
- The four guest photos in `web/public/demo/` were generated for the demo (the data pack only describes photos in words).
