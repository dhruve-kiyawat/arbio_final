# Manual test plan and visual checklist

Run before the demo video and before the live pitch. About 20 minutes. Tick each box.

**Setup:** `npm run dev` with `.env` filled in. Open http://localhost:5173 in Chrome or Edge at 100% zoom. Allow the microphone when asked.

**Fresh start:** in the ops console press **⟲** in the top bar to go back to Saturday 10:00.

---

## A. Landing and partners (1 min)

- [ ] `localhost:5173` shows the headline "Every guest problem has one baton…" and three cards: Talk to Arbio, Ops console, Radar.
- [ ] No partner list on the landing page (partners are described in the README).

## A2. Live view: any guest problem (2 min)

- [ ] Landing → **Watch it live** (log in first if asked; you come back to the Live view).
- [ ] Left: the guest's phone with the chat open. Right: what the Arbio team sees.
- [ ] **Any problem**: click "There is a smell of gas in the kitchen". Within about 5 s the right side shows (1) what the AI understood with its confidence, (2) the safety reply the guest got (leave the flat, call 112), (3) "Call Tobias Keller now" with Central Ops, due in 5 minutes, and a red "Safety first" label.
- [ ] Type your own problem in the box (any language, for example "Can we check out at 2pm?" or "Das WLAN funktioniert nicht"). The reply only says what is true for this guest, and one team gets the next step.
- [ ] **Locked out at night** / **Mould and a child** / **No heating** switch to the scripted stories.
- [ ] **Reset** starts Saturday 10:00 again.

## B. Staff login with 2FA (Vonage) (1 min)

- [ ] `/login`, email `lena.hartmann@arbio.example`, password `arbio-demo` → step 2 says an SMS was sent to `+49 ••• 933`.
- [ ] The SMS arrives on your phone within about 10 s.
- [ ] A wrong code is rejected with "Access denied: …" and you stay on the page.
- [ ] The right code opens the console at Saturday 10:00.

## C. Ops console at 10:00 (3 min)

- [ ] The top bar shows the clock **10:00 Sat 28/11** and Open ~19 · Urgent 4–5 · Prevented 0.
- [ ] The case list shows red dots for urgent cases. "Needs reply 11" is in the filters.
- [ ] Press **Let the AI answer all waiting guests**. Within about 5 s a toast says "AI replied to 12 waiting guests", and "Needs reply" drops to 0.
- [ ] Open **No heating · Lindenhof Loft 31**:
  - [ ] The dark **baton bar** shows "Property Management · Sophie Wendt" with a due time.
  - [ ] **Work orders** include "Call Haustechnik Kowalczyk" with two options (today 16:00 / Monday 08:00), "Ask owner (Frau Weiß)…", and "Go / no-go for next guest: Hannah Fischer…".
  - [ ] The **copilot** brief appears within about 5 s. The playbook steps and "What you should know" (Kowalczyk's boiler offer) are there.
  - [ ] **Draft reply** fills the composer within about 5 s, in English for Anna.
  - [ ] The **Timeline** tab shows entries with a "Why:" line.
- [ ] Open **Smoke detector · Hofgarten Family 7** (German guests): **Draft reply** is German and formal (Sie), with an English translation shown above it.

## D. Guest: lockout with verification (Daniel) (2 min)

- [ ] `/guest` → **Daniel Okafor** → the page shows "Upcoming stay", Lindenhof Studio 11, the dates and the access steps.
- [ ] Help → tap *"The door of the apartment does not open…"*.
- [ ] Within about 5 s the reply says the lock battery is very low, so it is not his code, and that an SMS code was sent.
- [ ] A lime **Confirm it is you** card appears. The SMS arrives on your phone (number from `GUEST_2FA_PHONE`).
- [ ] A wrong code shows an error. The right code brings the key box location and **code 2580**.
- [ ] The tracker at the top says "Backup access sent. Tell us when you are inside."
- [ ] In ops, the case "Guest cannot get into the flat · Lindenhof Studio 11" has work orders for the lock batteries (PM) and the key return (cleaning).

## E. Guest: photo (Camille) (1 min)

- [ ] `/guest/rsv-02979f46a940` → Help → **Send the mould photo**.
- [ ] The photo shows in the chat. Within about 8 s the reply describes what it shows (dark patches on the bathroom ceiling).
- [ ] In ops, open **Mould · Lindenhof Garden Flat 02**. The copilot shows **Triage · Gemini Decision 1** bars and **Guest photos**: mould ~98%, severity ~2.7/3, health risk ~93%.

## F. Guest: Call Arbio (Gradium) (2 min)

- [ ] `/guest/rsv-3eeb36b503f1` (Anna) → **Call Arbio**. The full-screen call opens and you hear "Hi Anna, this is Arbio. How can I help?"
- [ ] Say *"Any news? It is getting colder."*. Your words appear as the caption, then the AI answers out loud within about 5 s.
- [ ] While it speaks, say something: it stops talking and listens (interruption).
- [ ] The red button ends the call. The chat now holds both messages.

## G. Step-up 2FA on money (Vonage) (1 min)

- [ ] Ops → **Compensation claim · Lindenhof Loft 31** (Owen) → on the "Compensation: suggest 91 EUR" work order press **Offer 91 EUR**.
- [ ] A **Step-up verification** dialog appears and an SMS arrives. A wrong code is rejected; the right code approves it, and the timeline shows "Approved 91 EUR above the GC limit, confirmed with step-up 2FA".

## H. Replay and Radar (3 min)

- [ ] **Radar** shows 12 findings with evidence and source files, and "0 incidents prevented".
- [ ] **Replay** → **Run to Sunday 12:00**. It takes about 2 minutes; the timeline fills while it runs.
- [ ] Afterwards there are about 15 "did not happen" (green ✕) with reasons, for example "Daniel walked in with his personal code at 23:46" and "Owen got his answer the same day. No 2-star review".
- [ ] Radar → "Incidents that did not happen" lists them.

## I. Insights, handover and ClickHouse (2 min)

- [ ] **Insights** tiles show a median wait under a minute, the AI share of replies (~90%), incidents prevented and cases closed.
- [ ] With ClickHouse connected, a **ClickHouse** strip shows the number of events streamed this run and the query time (under 100 ms), and two extra charts appear: "Who answered, hour by hour" (AI agent in blue, colleague in orange, Berlin hours) and "How sure the AI was".
- [ ] **Prepare handover** writes a summary (Gemini 4) within about 15 s and lists open / contained / solved cases. **Confirm I own it** turns into "owned".
- [ ] In ClickHouse Cloud's SQL console, `SELECT kind, count() FROM baton.events GROUP BY kind` returns rows.

## J. Board, Playbook and Field app (1 min)

- [ ] **Board**: every open case sits in exactly one team lane. The scope filters (unit, building, property, portfolio) narrow the list. **Work orders** shows tasks per team.
- [ ] **Playbook**: pick "Guest cannot get into the flat" to see the steps by team, Never, What the guest sees, and Sources.
- [ ] **Field app**: pick Sophie Wendt, then **On my way** / **Done** on a task. The case and the baton update in the console.

---

## Visual checklist (do this on the screens you will record)

**Everywhere**
- [ ] No text cut off or overlapping, and no horizontal scrollbar at 100% zoom (1440 px wide or wider).
- [ ] The lime accent appears only on primary actions, eyebrows and highlights, not everywhere.
- [ ] Numbers line up (mono font) in the clock, SLA timers and stats.
- [ ] Light and dark mode both readable (switch your OS theme once). Record in **light**: it matches Arbio's site.

**Guest page (phone view: F12 → device toolbar → iPhone 14)**
- [ ] "Your Trip" headline, the flat name, and the tracker card before the map.
- [ ] Chat bubbles: guest on the right in black, Arbio on the left in grey, "ARBIO · AI · 10:00" under replies.
- [ ] The camera and microphone buttons are easy to tap. Quick-reply chips wrap and don't overflow.
- [ ] The call screen is centred, with captions readable and the red hang-up button at the bottom.

**Ops console**
- [ ] The baton bar is the most visible element on a case.
- [ ] Urgent cases (red dot) sit at the top of the list.
- [ ] Copilot blocks have no empty "Reading the case…" for more than about 5 s.
- [ ] Toasts appear bottom centre and disappear on their own.

**Before recording**
- [ ] Reset to Saturday 10:00, log in first, close DevTools, hide the bookmarks bar, and turn off notifications (Windows Focus).
- [ ] Use a browser profile without personal tabs or extensions.
