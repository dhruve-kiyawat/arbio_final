// Case engine primitives: open cases, add and move tasks, keep the baton and the guest tracker
// right, and write down WHY every automatic change happened.
import type { Case, Task, Priority, TeamKey, Scope, TimelineEntry, TaskStatus } from "./types.js";
import { world, nextId, log, addCase, addTask, tasksOf, resById, unitById, guestName, hhmm, dayLabel, caseById } from "./store.js";
import { slaDue, PRIORITY_ORDER, TEAMS } from "./playbook/ontology.js";
import { track } from "./integrations/clickhouse.js";

type Listener = () => void;
const listeners: Listener[] = [];
export const onChange = (fn: Listener) => listeners.push(fn);
export const changed = () => listeners.forEach((f) => f());

// hooks the playbook layer registers, so task changes can trigger playbook reactions
let taskHook: ((c: Case, t: Task, prev: TaskStatus) => void) | null = null;
export const setTaskHook = (fn: typeof taskHook) => (taskHook = fn);

export function timeline(c: Case, e: Omit<TimelineEntry, "at"> & { at?: number }) {
  c.timeline.push({ at: e.at ?? world.now, ...e });
  c.updatedAt = world.now;
  track({ sim: e.at ?? world.now, kind: `case_${e.kind}`, caseId: c.id, caseType: c.type, priority: c.priority, team: c.baton?.team, actor: e.actor, text: e.text, why: e.why });
}

export function scopeFor(level: Scope["level"], opts: { unitIds?: string[]; reservationIds?: string[]; label?: string }): Scope {
  const unitIds = opts.unitIds || [];
  const reservationIds = opts.reservationIds || [];
  let label = opts.label;
  if (!label) {
    if (level === "reservation") {
      const r = resById(reservationIds[0]);
      label = `${guestName(r)} · ${r?.listingName ?? ""}`;
    } else if (level === "unit") label = unitById(unitIds[0])?.profile?.name ?? "Unit";
    else label = level;
  }
  return { level, unitIds, reservationIds, label: label || level };
}

export function openCase(o: {
  type: string;
  title: string;
  summary: string;
  priority: Priority;
  scope: Scope;
  primaryReservationId?: string;
  source: Case["source"];
  flags?: string[];
  facts?: Record<string, any>;
  guestSteps?: string[];
  actor?: string;
  why?: string;
}): Case {
  const c: Case = {
    id: nextId("case"),
    type: o.type,
    title: o.title,
    summary: o.summary,
    priority: o.priority,
    status: "open",
    scope: o.scope,
    primaryReservationId: o.primaryReservationId,
    owner: { team: o.primaryReservationId ? "guest_comm" : "pm" },
    baton: { team: "guest_comm", reason: "New case" },
    flags: o.flags || [],
    conflicts: [],
    timeline: [],
    createdAt: world.now,
    updatedAt: world.now,
    slaDue: slaDue(o.priority, world.now),
    source: o.source,
    facts: o.facts || {},
  };
  if (o.guestSteps && o.primaryReservationId) {
    c.guest = { steps: o.guestSteps, current: 0, message: "We received your message and are on it.", updatedAt: world.now };
  }
  addCase(c);
  timeline(c, { actor: o.actor || "Baton", kind: "created", text: `Case opened: ${o.title}`, why: o.why });
  log({ kind: "case", text: `${c.id} opened · ${o.title}`, caseId: c.id, reservationId: o.primaryReservationId, actor: o.actor || "Baton" });
  return c;
}

export function addTaskTo(
  c: Case,
  s: Partial<Task> & { title: string; team: TeamKey; kind: Task["kind"]; rule?: string; why?: string },
): Task {
  // never duplicate the same rule's task on a case while it is still open
  if (s.rule) {
    const dup = tasksOf(c.id).find((t) => t.rule === s.rule && !["done", "cancelled"].includes(t.status));
    if (dup) return dup;
  }
  const t: Task = {
    id: nextId("task"),
    caseId: c.id,
    title: s.title,
    detail: s.detail,
    team: s.team,
    assignee: s.assignee,
    contact: s.contact,
    status: s.status || "todo",
    due: s.due,
    kind: s.kind,
    rule: s.rule,
    tags: s.tags || [],
    createdAt: world.now,
    updatedAt: world.now,
    options: s.options,
    blockedReason: s.blockedReason,
  };
  addTask(t);
  timeline(c, {
    actor: "Baton",
    kind: "task",
    text: `New task for ${TEAMS[t.team].label}${t.assignee ? ` (${t.assignee})` : ""}: ${t.title}`,
    why: s.why,
  });
  if (c.status === "open") c.status = "in_progress";
  recomputeBaton(c);
  return t;
}

export function setTask(t: Task, patch: Partial<Task>, actor = "Baton", why?: string) {
  const c = caseById(t.caseId)!;
  const prev = t.status;
  Object.assign(t, patch, { updatedAt: world.now });
  if (patch.status && patch.status !== prev) {
    const verb: Record<TaskStatus, string> = {
      todo: "reopened", in_progress: "started", blocked: "blocked", done: "done", cancelled: "cancelled",
    };
    timeline(c, {
      actor,
      kind: "task",
      text: `${t.title} · ${verb[patch.status]}${patch.result ? `: ${patch.result}` : ""}${patch.blockedReason ? ` (${patch.blockedReason})` : ""}`,
      why,
    });
    log({ kind: "task", text: `${t.id} ${verb[patch.status]} · ${t.title}`, caseId: c.id, actor });
    if (taskHook) taskHook(c, t, prev);
  } else if (patch.chosen) {
    const opt = t.options?.find((o) => o.id === patch.chosen);
    timeline(c, { actor, kind: "note", text: `Decision on "${t.title}": ${opt?.label ?? patch.chosen}`, why });
    if (taskHook) taskHook(c, t, prev);
  } else if (patch.due || patch.assignee) {
    timeline(c, { actor, kind: "task", text: `${t.title} · ${patch.assignee ? `assigned to ${patch.assignee}` : ""}${patch.due ? ` due ${dayLabel(patch.due)} ${hhmm(patch.due)}` : ""}`, why });
  }
  recomputeBaton(c);
  return t;
}

export const activeTasks = (c: Case) => tasksOf(c.id).filter((t) => ["todo", "in_progress", "blocked"].includes(t.status));

/** The baton: whoever must act next on this case. Every hand-over is logged (for baton analytics). */
export function recomputeBaton(c: Case) {
  const before = `${c.baton?.team}|${c.baton?.person || ""}`;
  computeBaton(c);
  const after = `${c.baton.team}|${c.baton.person || ""}`;
  const log: { team: string; person?: string; at: number }[] = (c.facts.batonLog ||= []);
  if (!log.length || before !== after || c.status === "closed") {
    const last = log[log.length - 1];
    const lastWasClosed = last?.team === "closed";
    const changedHolder = !last || last.team !== String(c.baton.team) || last.person !== c.baton.person;
    if (changedHolder || (c.status === "closed" && !lastWasClosed)) {
      log.push({ team: c.status === "closed" ? "closed" : c.baton.team, person: c.baton.person, at: world.now });
      track({ sim: world.now, kind: "baton", caseId: c.id, caseType: c.type, priority: c.priority, team: c.status === "closed" ? "closed" : c.baton.team, person: c.baton.person, text: c.baton.reason });
    }
  }
}

function computeBaton(c: Case) {
  if (c.status === "closed") {
    c.baton = { team: "guest_comm", reason: "Closed" };
    return;
  }
  const act = activeTasks(c).filter((t) => t.status !== "blocked");
  const blocked = activeTasks(c).filter((t) => t.status === "blocked");
  const pick = act.sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.createdAt - b.createdAt)[0];
  if (pick) {
    c.baton = { team: pick.team, person: pick.assignee, reason: pick.title, due: pick.due };
  } else if (blocked.length) {
    const b = blocked[0];
    c.baton = { team: b.team, person: b.assignee, reason: `Waiting: ${b.blockedReason || b.title}`, due: b.due };
  } else if (c.status === "fixed") {
    c.baton = { team: "guest_comm", reason: "Fix confirmed. Tell the guest and close." };
  } else if (c.status === "waiting") {
    c.baton = { team: "guest", reason: "Waiting for the guest to answer" };
  } else {
    c.baton = { team: c.owner.team, reason: "Decide next step" };
  }
}

export function escalate(c: Case, to: Priority, why: string, actor = "Baton") {
  if (PRIORITY_ORDER.indexOf(to) >= PRIORITY_ORDER.indexOf(c.priority)) return;
  const from = c.priority;
  c.priority = to;
  c.slaDue = Math.min(c.slaDue, slaDue(to, world.now));
  timeline(c, { actor, kind: "escalation", text: `Priority ${from} → ${to}`, why });
  log({ kind: "case", text: `${c.id} escalated to ${to}: ${why}`, caseId: c.id, actor });
}

export function addFlag(c: Case, f: string) {
  if (!c.flags.includes(f)) c.flags.push(f);
}

export function guestUpdate(c: Case, step: number, message: string) {
  if (!c.guest) return;
  c.guest.current = Math.max(0, Math.min(step, c.guest.steps.length - 1));
  c.guest.message = message;
  c.guest.updatedAt = world.now;
  timeline(c, { actor: "Baton", kind: "guest_update", text: `Guest tracker: ${message}` });
}

export function setStatus(c: Case, status: Case["status"], actor = "Baton", why?: string) {
  if (c.status === status) return;
  c.status = status;
  if (status === "closed") c.closedAt = world.now;
  timeline(c, { actor, kind: "status", text: `Status → ${status}`, why });
  log({ kind: "case", text: `${c.id} ${status} · ${c.title}`, caseId: c.id, actor });
  if (status === "closed") tasksOf(c.id).filter((t) => t.status === "todo").forEach((t) => setTask(t, { status: "cancelled" }, actor, "Case closed"));
  recomputeBaton(c);
}

export function openCasesFor(reservationId?: string) {
  return world.cases.filter((c) => c.status !== "closed" && (c.primaryReservationId === reservationId || c.scope.reservationIds.includes(reservationId || "-")));
}

export function findCase(pred: (c: Case) => boolean) {
  return world.cases.find((c) => c.status !== "closed" && pred(c));
}

export function caseView(c: Case) {
  return { ...c, tasks: tasksOf(c.id) };
}

export function prevented(text: string, caseId?: string) {
  world.prevented.push({ at: world.now, text, caseId });
  track({ sim: world.now, kind: "prevented", caseId, text });
  log({ kind: "prevented", text, caseId, actor: "Baton" });
  const c = caseId ? caseById(caseId) : undefined;
  if (c) timeline(c, { actor: "Baton", kind: "prevented", text });
}
