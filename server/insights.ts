// "Would we use it on Monday": numbers about ownership and speed, and the shift handover
// HOW_WE_WORK §11.6 asks for (solved / contained / open, the next team confirms it owns the case).
import type { Case } from "./types.js";
import { world, SNAPSHOT, hhmm, guestName, resById, tasksOf, iso } from "./store.js";
import { TEAMS } from "./playbook/ontology.js";
import { timeline, changed, addFlag } from "./engine.js";
import { llmJSON, llmStatus } from "./llm.js";

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const p90 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.9))] : null);

export function insights() {
  const now = world.now;
  // baton hold time per team (minutes), over the replayed period
  const hold: Record<string, number> = {};
  const holdOpen: Record<string, number> = {};
  for (const c of world.cases) {
    const log = (c.facts.batonLog || []) as { team: string; at: number }[];
    for (let i = 0; i < log.length; i++) {
      if (log[i].team === "closed") continue;
      const end = i + 1 < log.length ? log[i + 1].at : now;
      const mins = Math.max(0, (end - Math.max(log[i].at, SNAPSHOT)) / 60_000);
      hold[log[i].team] = (hold[log[i].team] || 0) + mins;
      if (i === log.length - 1 && c.status !== "closed") holdOpen[log[i].team] = (holdOpen[log[i].team] || 0) + 1;
    }
  }
  // first response to guest messages after the snapshot: how long did a guest wait?
  const waits: number[] = [];
  const aiWaits: number[] = [];
  let aiReplies = 0, staffReplies = 0, autoReplies = 0;
  for (const conv of world.conversations) {
    const msgs = conv.messages || [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      const t = new Date(m.date).getTime();
      if (t < SNAPSHOT) continue;
      if (!m.isIncoming) {
        if (m.sentBy === "Baton AI") aiReplies++;
        else if (m.isAutomation || m.sentBy === "Auto-reply") autoReplies++;
        else staffReplies++;
        continue;
      }
      const reply = msgs.slice(i + 1).find((x: any) => !x.isIncoming);
      if (reply) {
        const w = Math.max(0, (new Date(reply.date).getTime() - t) / 60_000);
        waits.push(w);
        if (reply.sentBy === "Baton AI") aiWaits.push(w);
      }
    }
  }
  // work still to do per team, and how much of it is late
  const openTasks: Record<string, { open: number; overdue: number }> = {};
  for (const t of world.tasks) {
    if (!["todo", "in_progress", "blocked"].includes(t.status)) continue;
    const o = (openTasks[t.team] ||= { open: 0, overdue: 0 });
    o.open++;
    if (t.due && t.due < now) o.overdue++;
  }
  const closed = world.cases.filter((c) => c.status === "closed");
  const ttc = closed.filter((c) => c.closedAt).map((c) => (c.closedAt! - c.createdAt) / 60_000);
  const teams = Object.keys(TEAMS).filter((k) => !["ai_agent"].includes(k));
  return {
    now,
    since: SNAPSHOT,
    hold: teams.map((k) => ({ team: k, label: TEAMS[k as keyof typeof TEAMS].label, hours: Math.round(((hold[k] || 0) / 60) * 10) / 10, holdingNow: holdOpen[k] || 0 })).filter((x) => x.hours > 0 || x.holdingNow > 0).sort((a, b) => b.hours - a.hours),
    tasks: teams.map((k) => ({ team: k, label: TEAMS[k as keyof typeof TEAMS].label, ...(openTasks[k] || { open: 0, overdue: 0 }) })).filter((x) => x.open > 0).sort((a, b) => b.open - a.open),
    response: { medianMin: median(waits), p90Min: p90(waits), aiMedianMin: median(aiWaits), answered: waits.length },
    replies: { ai: aiReplies, staff: staffReplies, auto: autoReplies, aiShare: aiReplies + staffReplies ? Math.round((aiReplies / (aiReplies + staffReplies)) * 100) : 0 },
    cases: {
      open: world.cases.filter((c) => c.status !== "closed").length,
      closed: closed.length,
      medianCloseH: ttc.length ? Math.round((median(ttc)! / 60) * 10) / 10 : null,
      bySource: ["guest", "inbox", "radar"].map((s) => ({ source: s, n: world.cases.filter((c) => c.source === s).length })),
    },
    prevented: world.prevented.length,
  };
}

// ---------------------------------------------------------------- shift handover
export type HandoverState = "solved" | "contained" | "open";

function classify(c: Case): HandoverState {
  if (c.status === "closed" || c.status === "fixed") return "solved";
  const guestStillAffected = c.priority === "urgent" || c.flags.includes("guest_update_overdue") || c.flags.includes("awaiting_reply") || (c.guest && c.guest.current <= 1);
  return guestStillAffected ? "open" : "contained";
}

export async function shiftHandover(fromH = 12) {
  const since = world.now - fromH * 3600_000;
  const touched = world.cases.filter((c) => c.updatedAt >= since || c.status !== "closed");
  const items = touched.map((c) => {
    const state = classify(c);
    const next = tasksOf(c.id).filter((t) => ["todo", "in_progress", "blocked"].includes(t.status)).sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity))[0];
    return {
      caseId: c.id, title: c.title, state, priority: c.priority,
      guest: c.primaryReservationId ? guestName(resById(c.primaryReservationId)) : null,
      owner: TEAMS[c.baton.team]?.label, person: c.baton.person, next: next ? `${next.title}${next.due ? ` (due ${hhmm(next.due)})` : ""}` : null,
      owned: c.flags.includes("ownership_confirmed"),
    };
  }).sort((a, b) => ["open", "contained", "solved"].indexOf(a.state) - ["open", "contained", "solved"].indexOf(b.state));
  const counts = { open: items.filter((i) => i.state === "open").length, contained: items.filter((i) => i.state === "contained").length, solved: items.filter((i) => i.state === "solved").length };
  let summary = `${counts.open} open, ${counts.contained} contained, ${counts.solved} solved. ${items.filter((i) => i.state === "open").slice(0, 3).map((i) => `${i.title}: ${i.next || "decide next step"}`).join(" · ")}`;
  let source = "rules";
  if (llmStatus().enabled) {
    try {
      const out = await llmJSON<{ summary: string }>(
        "You write the shift handover for Arbio Guest Communication (HOW_WE_WORK: at the end of a shift every case is marked solved, contained or open, and the next team confirms it owns it). Write 4 to 6 short lines, most urgent first: what the next shift must do first and by when, who owns it, which guest is still affected, and one risk to watch. Plain text, no markdown, no greeting.",
        JSON.stringify({ now: iso(world.now), counts, cases: items.slice(0, 25) }),
        { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
      );
      summary = out.summary;
      source = "gemini";
    } catch { /* keep the rules summary */ }
  }
  return { at: world.now, counts, summary, source, items };
}

export function confirmOwnership(c: Case, who: string) {
  addFlag(c, "ownership_confirmed");
  timeline(c, { actor: who, kind: "baton", text: `Ownership confirmed by ${who} (${TEAMS[c.baton.team]?.label}) at shift change`, why: "HOW_WE_WORK §11.6: the next team confirms it owns the case" });
  changed();
}
