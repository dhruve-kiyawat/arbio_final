import { useMemo, useState } from "react";
import { useOps } from "./Shell";
import { useData } from "../../lib/api";
import { Team, TEAM_META, Spinner } from "../../components/ui";

export default function Playbook() {
  const { v } = useOps();
  const { data } = useData<any>("/api/ops/playbooks", v);
  const [sel, setSel] = useState("heating_unit");
  const groups = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const p of data?.playbooks || []) m.set(p.group, [...(m.get(p.group) || []), p]);
    return [...m.entries()];
  }, [data]);
  if (!data) return <div className="empty"><Spinner /></div>;
  const p = data.playbooks.find((x: any) => x.key === sel) || data.playbooks[0];
  return (
    <div className="scroll" style={{ height: "100%" }}>
      <div className="pb-wrap">
        <span className="eyebrow">The playbook</span>
        <h1 className="h1 mt-16" style={{ fontSize: 52, maxWidth: 1000 }}>What to do, written down.</h1>
        <p className="ink2 mt-16" style={{ maxWidth: 820 }}>
          The data says what a flat is. The playbook says what to do when something goes wrong in it: which steps, which team, when to escalate, what the guest is told, and what nobody may do. The AI only phrases; every promise comes from here. Sources: HOW_WE_WORK.md, knowledge entries and unit notes, plus rules we added where the pack leaves gaps (marked).
        </p>

        <div className="pb-grid">
          <nav className="pb-list">
            {groups.map(([g, list]) => (
              <div key={g} style={{ marginBottom: 14 }}>
                <div className="label" style={{ padding: "0 12px 6px" }}>{g}</div>
                {list.map((x: any) => (
                  <button key={x.key} aria-pressed={x.key === p.key} onClick={() => setSel(x.key)}>
                    <span className="grow">{x.name.split(" (")[0]}</span>
                    {x.live > 0 && <span className="chip" style={{ height: 18 }}>{x.live}</span>}
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <article className="col gap-24">
            <div>
              <div className="row wrap" style={{ gap: 6 }}>
                <span className="chip">{p.scope} scope</span>
                <span className={`chip ${p.basePriority === "urgent" ? "chip-red" : p.basePriority === "high" ? "chip-amber" : "chip-blue"}`}>starts {p.basePriority}</span>
                {p.detect && <span className="chip mono" title={p.detect} style={{ maxWidth: 360, overflow: "hidden" }}>detects: {p.detect.slice(0, 40)}…</span>}
              </div>
              <h2 className="h2 mt-12">{p.name}</h2>
              <p className="ink2 mt-8">{p.description}</p>
              <div className="row wrap mt-12" style={{ gap: 6 }}>{p.teams.map((t: string) => <Team key={t} team={t} />)}</div>
            </div>

            <div className="card card-pad">
              <span className="label">Steps</span>
              <div className="flow mt-8">
                {p.steps.map((s: any, i: number) => (
                  <div className="flow-step" key={i}>
                    <span className="flow-num" style={{ borderColor: TEAM_META[s.team]?.color }}>{i + 1}</span>
                    <span>{s.title}</span>
                    <Team team={s.team} compact />
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 14 }}>
              <div className="card card-pad"><span className="label">The AI may do alone</span>{p.selfHelp.length ? p.selfHelp.map((x: string, i: number) => <p key={i} className="small mt-8">✓ {x}</p>) : <p className="small muted mt-8">Nothing: a person decides.</p>}</div>
              <div className="card card-pad"><span className="label">Escalate when</span>{p.escalation.length ? p.escalation.map((x: string, i: number) => <p key={i} className="small mt-8">↑ {x}</p>) : <p className="small muted mt-8">-</p>}</div>
              <div className="card card-pad" style={{ background: "var(--red-bg)", borderColor: "transparent" }}><span className="label">Never</span>{p.neverDo.map((x: string, i: number) => <p key={i} className="small mt-8">✕ {x}</p>)}</div>
              <div className="card card-pad"><span className="label">Done when</span><p className="small mt-8">{p.closeWhen}</p></div>
            </div>

            {p.guestSteps?.length > 0 && (
              <div className="tracker">
                <span className="label">What the guest sees (no more than they need)</span>
                <div className="tracker-steps">{p.guestSteps.map((s: string, i: number) => <span key={i} data-on={i <= 1} />)}</div>
                <div className="tracker-names">{p.guestSteps.map((s: string, i: number) => <span key={i} data-on={i <= 1}>{s}</span>)}</div>
              </div>
            )}

            {p.tips.length > 0 && <div className="card card-pad"><span className="label">Knowledge from the data (shown to the colleague)</span>{p.tips.map((x: string, i: number) => <p key={i} className="small mt-8">{x}</p>)}</div>}
            <p className="tiny muted">Sources: {p.sources.join(" · ")}</p>
          </article>
        </div>

        <div className="mt-40" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(340px,1fr))", gap: 16 }}>
          <div className="card card-pad">
            <span className="label">Rules for every case</span>
            {data.rules.map((r: any) => <div className="rule mt-8" key={r.id}><span className="mono tiny muted">{r.id}</span><span className="small">{r.text} <span className="tiny muted">· {r.src}</span></span></div>)}
          </div>
          <div className="col gap-16">
            <div className="card card-pad">
              <span className="label">Compensation limits (our assumption, change in one place)</span>
              <p className="small mt-8">Guest Communication: up to <b>{data.compensation.gcMaxPctOfStay}%</b> of the stay and <b>{data.compensation.gcMaxEur} €</b>. Guest Experience: up to <b>{data.compensation.gxMaxEur} €</b>. Above: senior + Finance.</p>
              <p className="small mt-8">Per affected night, share of the nightly rate: {Object.entries(data.compensation.severity).map(([k, v]: any) => `${k} ${Math.round(v * 100)}%`).join(" · ")}</p>
            </div>
            <div className="card card-pad">
              <span className="label">Teams and when they work</span>
              {data.teams.filter((t: any) => t.key !== "guest").map((t: any) => (
                <div key={t.key} className="row between mt-8" style={{ alignItems: "flex-start", gap: 12 }}>
                  <Team team={t.key} compact />
                  <span className="small ink2" style={{ textAlign: "right" }}>{t.does}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div style={{ height: 60 }} />
      </div>
    </div>
  );
}
