export type Priority = "urgent" | "high" | "medium" | "low";
export type ScopeLevel = "reservation" | "unit" | "building" | "property" | "portfolio";

/** Who can hold the baton. Teams match HOW_WE_WORK.md, plus outside parties. */
export type TeamKey =
  | "ai_agent"
  | "guest_comm"
  | "pm"
  | "cleaning"
  | "technician"
  | "guest_experience"
  | "central_ops"
  | "finops"
  | "owner"
  | "building_mgmt"
  | "guest";

export type CaseStatus = "open" | "in_progress" | "waiting" | "fixed" | "closed";
export type TaskStatus = "todo" | "in_progress" | "blocked" | "done" | "cancelled";

export interface Scope {
  level: ScopeLevel;
  unitIds: string[];
  reservationIds: string[];
  label: string;
}

export interface TimelineEntry {
  at: number;
  actor: string; // "Baton", "AI agent", "Lena Hartmann", "Haustechnik Kowalczyk", ...
  kind: "created" | "task" | "message" | "event" | "escalation" | "note" | "status" | "baton" | "guest_update" | "prevented";
  text: string;
  why?: string; // the playbook rule behind an automatic change
}

export interface Conflict {
  fact: string;
  values: { value: string; source: string; date?: string; ref?: string }[];
  advice: string;
}

export interface GuestTracker {
  steps: string[];
  current: number;
  message: string; // what the guest sees, short
  updatedAt: number;
}

export interface Case {
  id: string;
  type: string; // playbook key
  title: string;
  summary: string;
  priority: Priority;
  status: CaseStatus;
  scope: Scope;
  primaryReservationId?: string;
  owner: { team: TeamKey; person?: string };
  baton: { team: TeamKey; person?: string; reason: string; due?: number };
  flags: string[];
  conflicts: Conflict[];
  timeline: TimelineEntry[];
  guest?: GuestTracker;
  createdAt: number;
  updatedAt: number;
  slaDue: number;
  source: "guest" | "radar" | "staff" | "event" | "inbox";
  nextGuestUpdateDue?: number;
  compensation?: { suggestedPct: number; suggestedEur: number; approver: string; reason: string; offeredEur?: number };
  facts: Record<string, any>;
  closedAt?: number;
}

export interface Task {
  id: string;
  caseId: string;
  title: string;
  detail?: string;
  team: TeamKey;
  assignee?: string;
  contact?: string; // phone / email of an outside party
  status: TaskStatus;
  due?: number;
  kind: "repair" | "clean" | "call" | "approve" | "notify" | "relocate" | "refund" | "check" | "update" | "visit" | "decide" | "listing" | "deliver";
  rule?: string; // playbook rule id that created it
  tags: string[]; // machine tags, used by the replay to decide which "If..." events happen
  result?: string;
  blockedReason?: string;
  createdAt: number;
  updatedAt: number;
  options?: { id: string; label: string; detail?: string }[]; // decisions to pick from
  chosen?: string;
}

export interface Activity {
  id: string;
  at: number;
  kind: "guest_message" | "ai_reply" | "staff_message" | "event" | "case" | "task" | "radar" | "replay" | "prevented" | "system";
  text: string;
  caseId?: string;
  reservationId?: string;
  actor?: string;
}

export interface World {
  now: number;
  units: any[];
  properties: any[];
  reservations: any[];
  conversations: any[];
  knowledge: any[];
  people: any[];
  jobs: any[];
  locks: { devices: any[]; accessCodes: any[] };
  emails: any[];
  situations: any[];
  cases: Case[];
  tasks: Task[];
  activity: Activity[];
  seq: { case: number; task: number; act: number; msg: number };
  replay: { fired: string[]; skipped: { key: string; reason: string }[]; playing: boolean; speed: number; autoStaff: boolean };
  prevented: { at: number; text: string; caseId?: string }[];
  radarDismissed: string[];
  verifications: Record<string, { requestId?: string; demoCode?: string; verifiedAt?: number; purpose: string; to?: string; startedAt: number }>;
}

/** What the language layer extracts from a guest message. */
export interface Understanding {
  caseType: string;
  language: string;
  summary: string;
  urgencySignals: string[]; // child, medical, danger, cold, locked_out, work_call, health
  asks: string[]; // refund, move, hotel, compensation, late_checkout, early_checkin, extend, item, parking, info
  confirmsFixed: boolean;
  sentiment: "calm" | "worried" | "frustrated" | "angry";
  entities: Record<string, string>;
  source: "gemini" | "rules" | "decision";
  /** Calibrated probability of caseType (Gemini Decision 1) */
  confidence?: number;
  alternatives?: { type: string; p: number }[];
  /** All yes/no probabilities from the triage (danger, child, wants_move, ...) */
  signals?: Record<string, number>;
  urgency?: number; // 0..3
  ms?: number;
}
