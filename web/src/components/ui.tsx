import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

export const TEAM_META: Record<string, { label: string; short: string; color: string }> = {
  ai_agent: { label: "AI agent", short: "AI", color: "#7a9a1a" },
  guest_comm: { label: "Guest Communication", short: "GC", color: "#2e90fa" },
  pm: { label: "Property Management", short: "PM", color: "#f79009" },
  cleaning: { label: "Cleaning partner", short: "CL", color: "#12b76a" },
  technician: { label: "Technician", short: "TE", color: "#9e77ed" },
  guest_experience: { label: "Guest Experience", short: "GX", color: "#ee46bc" },
  central_ops: { label: "Central Ops", short: "CO", color: "#06aed4" },
  finops: { label: "FinOps", short: "FI", color: "#667085" },
  owner: { label: "Owner", short: "OW", color: "#b54708" },
  building_mgmt: { label: "Building mgmt", short: "HV", color: "#475467" },
  guest: { label: "Guest", short: "GU", color: "#121212" },
};

export function Logo({ sub }: { sub?: string }) {
  return (
    <span className="logo">
      <span className="logo-mark"><i /></span>
      <span>Baton</span>
      {sub && <span className="label" style={{ marginLeft: 2 }}>{sub}</span>}
    </span>
  );
}

export function Team({ team, person, compact }: { team: string; person?: string; compact?: boolean }) {
  const m = TEAM_META[team] || { label: team, short: "?", color: "#999" };
  return (
    <span className="team" title={m.label}>
      <b style={{ background: m.color }}>{m.short}</b>
      {compact ? (person || m.label) : <>{m.label}{person ? <span className="muted">· {person}</span> : null}</>}
    </span>
  );
}

export function Prio({ p }: { p: string }) {
  return <span className={`prio prio-${p}`} title={p} />;
}

export function PrioChip({ p }: { p: string }) {
  const cls = p === "urgent" ? "chip-red" : p === "high" ? "chip-amber" : p === "medium" ? "chip-blue" : "";
  return <span className={`chip ${cls}`}><Prio p={p} />{p}</span>;
}

export function Scope({ level, label }: { level: string; label?: string }) {
  return <span className={`scope scope-${level}`} title={label}>{level}{label ? <span style={{ textTransform: "none", fontFamily: "var(--font)", fontSize: 11 }} className="ellipsis">· {label}</span> : null}</span>;
}

const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string }[]>([]);
  const push = useCallback((msg: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, msg }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" aria-live="polite">{items.map((i) => <div key={i.id} className="toast">{i.msg}</div>)}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Spinner({ size = 14 }: { size?: number }) {
  return <svg className="spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M21 12a9 9 0 1 1-6.2-8.56" strokeLinecap="round" /></svg>;
}

export const STATUS_LABEL: Record<string, string> = { open: "Open", in_progress: "In progress", waiting: "Waiting", fixed: "Fixed", closed: "Closed" };
