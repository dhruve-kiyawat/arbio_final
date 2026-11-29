import { useNavigate } from "react-router-dom";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { useOps } from "./Shell";
import { hhmm, dayShort } from "../../lib/api";

export default function Radar() {
  const { state } = useOps();
  const nav = useNavigate();
  const items = [...state.radar].sort((a: any, b: any) => ["critical", "warning", "info"].indexOf(a.severity) - ["critical", "warning", "info"].indexOf(b.severity));
  return (
    <div className="scroll" style={{ height: "100%" }}>
      <div className="radar-wrap">
        <div className="row wrap" style={{ gap: 32, alignItems: "flex-end" }}>
          <div style={{ maxWidth: 640 }}>
            <span className="eyebrow">Radar</span>
            <h1 className="h1 mt-16" style={{ fontSize: 56 }}>Problems nobody has reported yet.</h1>
            <p className="ink2 mt-16">Baton reads locks, calendars, the cleaning plan, the ops mailbox and every knowledge entry, and compares them. Each finding opens a case with work orders, before a guest has to write.</p>
          </div>
          <div className="grow" />
          <div className="col" style={{ gap: 4 }}><span className="big-num">{items.length}</span><span className="label">found in the data</span></div>
          <div className="col" style={{ gap: 4 }}><span className="big-num" style={{ background: "var(--brand)", color: "#121212", padding: "4px 8px", borderRadius: 10 }}>{state.prevented.length}</span><span className="label">incidents prevented</span></div>
        </div>

        <div className="radar-grid">
          {items.map((r: any) => (
            <article key={r.key} className="radar-card" data-sev={r.severity}>
              <div className="row between">
                <span className={`chip ${r.severity === "critical" ? "chip-red" : r.severity === "warning" ? "chip-amber" : "chip-blue"}`}>{r.severity}</span>
                <span className="label">{r.scope}</span>
              </div>
              <h3 className="h3 balance">{r.title}</h3>
              <p className="small ink2">{r.detail}</p>
              <div className="col" style={{ gap: 0 }}>
                {r.evidence.map((e: any, i: number) => <div key={i} className="evidence"><span>{e.label}</span><span className="label" style={{ fontSize: 9.5 }}>{e.source}</span></div>)}
              </div>
              {r.caseId && <button className="btn btn-outline btn-sm" style={{ alignSelf: "flex-start", marginTop: "auto" }} onClick={() => nav(`/ops/case/${r.caseId}`)}>Open {r.caseId} <ArrowRight size={12} /></button>}
            </article>
          ))}
        </div>

        <div className="mt-40">
          <h2 className="h2">Incidents that did not happen</h2>
          <p className="small muted mt-8">Events from the situations that only happen "if nobody acts". Run the replay with auto-staff on to fill this list.</p>
          <div className="mt-16">
            {state.prevented.length === 0 && <div className="panel small muted">None yet. Press play in the top bar.</div>}
            {[...state.prevented].reverse().map((p: any, i: number) => (
              <div key={i} className="row" style={{ padding: "12px 0", borderBottom: "1px solid var(--line)", gap: 12 }}>
                <ShieldCheck size={18} style={{ color: "var(--green)", flex: "none" }} />
                <span className="mono small" style={{ width: 92, flex: "none" }}>{dayShort(p.at)} {hhmm(p.at)}</span>
                <span className="grow">{p.text}</span>
                {p.caseId && <button className="btn btn-ghost btn-sm" onClick={() => nav(`/ops/case/${p.caseId}`)}>{p.caseId}</button>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
