import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock } from "lucide-react";
import { useOps } from "./Shell";
import { dueLabel } from "../../lib/api";
import { Team, Prio, Scope, TEAM_META } from "../../components/ui";

const LANES = ["guest_comm", "pm", "cleaning", "technician", "central_ops", "guest_experience", "finops", "guest"];

export default function Board() {
  const { state } = useOps();
  const nav = useNavigate();
  const [mode, setMode] = useState<"baton" | "orders">("baton");
  const [scope, setScope] = useState("all");
  const open = useMemo(() => state.cases.filter((c: any) => c.status !== "closed" && (scope === "all" || c.scope.level === scope)), [state.cases, scope]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div className="row wrap" style={{ padding: "14px 16px 0", gap: 12 }}>
        <div>
          <h2 className="h3">{mode === "baton" ? "Who holds the baton" : "Work orders by team"}</h2>
          <p className="small muted">{mode === "baton" ? "Every open case sits with exactly one team: the one that must act next." : "Every open task, per team. One case can have work in several teams."}</p>
        </div>
        <div className="grow" />
        <div className="filters" style={{ marginTop: 0 }}>
          {["all", "reservation", "unit", "building", "property", "portfolio"].map((s) => <button key={s} aria-pressed={scope === s} onClick={() => setScope(s)}>{s}</button>)}
        </div>
        <div className="filters" style={{ marginTop: 0 }}>
          <button aria-pressed={mode === "baton"} onClick={() => setMode("baton")}>Cases</button>
          <button aria-pressed={mode === "orders"} onClick={() => setMode("orders")}>Work orders</button>
        </div>
      </div>
      <div className="board" style={{ flex: 1 }}>
        {LANES.map((lane) => {
          const items = mode === "baton"
            ? open.filter((c: any) => c.baton.team === lane)
            : open.flatMap((c: any) => c.tasks.filter((t: any) => t.team === lane && ["todo", "in_progress", "blocked"].includes(t.status)).map((t: any) => ({ ...t, _case: c })));
          const m = TEAM_META[lane];
          return (
            <div className="lane" key={lane}>
              <div className="lane-head">
                <span className="dot" style={{ background: m.color, width: 10, height: 10 }} />
                <span className="strong small">{m.label}</span>
                <span className="grow" />
                <span className="mono small">{items.length}</span>
              </div>
              <div className="lane-body">
                {mode === "baton" && items.sort((a: any, b: any) => (a.baton.due ?? Infinity) - (b.baton.due ?? Infinity)).map((c: any) => {
                  const d = dueLabel(c.baton.due, state.now);
                  const done = c.tasks.filter((t: any) => t.status === "done").length;
                  const others = Array.from(new Set(c.tasks.filter((t: any) => ["todo", "in_progress", "blocked"].includes(t.status) && t.team !== lane).map((t: any) => t.team))) as string[];
                  return (
                    <div key={c.id} className="bcard" onClick={() => nav(`/ops/case/${c.id}`)}>
                      <div className="row" style={{ alignItems: "flex-start" }}><Prio p={c.priority} /><span className="small strong grow" style={{ marginTop: -3 }}>{c.title}</span></div>
                      <p className="tiny ink2 mt-8">{c.baton.person ? <b>{c.baton.person}: </b> : null}{c.baton.reason}</p>
                      <div className="row wrap mt-8" style={{ gap: 4 }}>
                        <Scope level={c.scope.level} />
                        {d.text && <span className={`sla ${d.cls}`}><Clock size={10} style={{ verticalAlign: -1 }} /> {d.text}</span>}
                      </div>
                      <div className="row mt-8" style={{ gap: 6 }}>
                        <div style={{ flex: 1, height: 4, borderRadius: 4, background: "var(--bg-3)", overflow: "hidden" }}><div style={{ width: `${(done / Math.max(1, c.tasks.length)) * 100}%`, height: "100%", background: "var(--ink)" }} /></div>
                        <span className="mono tiny muted">{done}/{c.tasks.length}</span>
                      </div>
                      {others.length > 0 && <div className="row wrap mt-8" style={{ gap: 3 }}><span className="tiny muted">also:</span>{others.map((t) => <span key={t} className="dot" title={TEAM_META[t]?.label} style={{ background: TEAM_META[t]?.color }} />)}</div>}
                    </div>
                  );
                })}
                {mode === "orders" && items.sort((a: any, b: any) => (a.due ?? Infinity) - (b.due ?? Infinity)).map((t: any) => {
                  const d = dueLabel(t.due, state.now);
                  return (
                    <div key={t.id} className="bcard" onClick={() => nav(`/ops/case/${t._case.id}`)}>
                      <div className="small strong">{t.title}</div>
                      <div className="row wrap mt-8" style={{ gap: 4 }}>
                        {t.assignee && <span className="chip">{t.assignee}</span>}
                        {t.status === "blocked" && <span className="chip chip-red">blocked</span>}
                        {t.status === "in_progress" && <span className="chip chip-blue">in progress</span>}
                        {d.text && <span className={`sla ${d.cls}`}>{d.text}</span>}
                      </div>
                      <div className="tiny muted mt-8 ellipsis">{t._case.id} · {t._case.title}</div>
                    </div>
                  );
                })}
                {!items.length && <div className="tiny muted" style={{ padding: 12, textAlign: "center" }}>Nothing here</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
