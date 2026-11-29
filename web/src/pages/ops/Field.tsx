import { useEffect, useState } from "react";
import { Check, Ban, Play, Phone, MapPin } from "lucide-react";
import { useOps } from "./Shell";
import { api, useData, dueLabel, initials as ini } from "../../lib/api";
import { Prio, Spinner, useToast } from "../../components/ui";

export default function Field() {
  const { v, state } = useOps();
  const { data: people } = useData<any[]>("/api/ops/people", v);
  const [who, setWho] = useState<string>("Sophie Wendt");
  const { data, reload } = useData<any>(`/api/ops/field/${encodeURIComponent(who)}`, v);
  const toast = useToast();
  const withTasks = (people || []).filter((p) => p.hasTasks);
  useEffect(() => { if (withTasks.length && !withTasks.some((p) => p.name === who)) setWho(withTasks[0].name); }, [people]);

  async function patch(t: any, body: any) {
    try { await api(`/api/ops/task/${t.id}`, { method: "PATCH", body }); reload(); toast("Updated · the case knows"); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="scroll" style={{ height: "100%", background: "var(--bg-2)" }}>
      <div className="field">
        <span className="eyebrow">Field app</span>
        <h1 className="h2 mt-8">What cleaners, technicians and the local team see on their phone.</h1>
        <p className="small ink2 mt-8">One list, theirs. Done or blocked here changes the case, the baton and what the guest sees.</p>
        <div className="row wrap mt-16" style={{ gap: 6 }}>
          {withTasks.map((p) => (
            <button key={p.name} className={`chip ${p.name === who ? "chip-ink" : "chip-outline"}`} style={{ height: 28 }} onClick={() => setWho(p.name)}>{p.name}</button>
          ))}
        </div>
        <div className="card mt-16" style={{ padding: 16, display: "flex", gap: 12, alignItems: "center" }}>
          <span className="avatar">{ini(who)}</span>
          <div className="grow"><div className="strong">{who}</div><div className="tiny ink2">{(people || []).find((p) => p.name === who)?.description} · {(people || []).find((p) => p.name === who)?.availability}</div></div>
          <span className="chip">{data?.tasks?.filter((t: any) => !["done", "cancelled"].includes(t.status)).length ?? "…"} open</span>
        </div>
        {!data && <div className="empty"><Spinner /></div>}
        {data?.tasks?.map((t: any) => {
          const d = dueLabel(t.due, state.now);
          return (
            <div key={t.id} className="ftask" data-s={t.status}>
              <div className="row" style={{ alignItems: "flex-start" }}>
                <Prio p={t.case.priority} />
                <div className="grow" style={{ marginTop: -4 }}>
                  <div className="strong">{t.title}</div>
                  <div className="row wrap mt-4" style={{ gap: 6 }}>
                    <span className="chip"><MapPin size={10} />{t.case.scope}</span>
                    {d.text && !["done", "cancelled"].includes(t.status) && <span className={`sla ${d.cls}`}>{d.text}</span>}
                    {t.status !== "todo" && <span className="chip">{t.status.replace("_", " ")}</span>}
                  </div>
                </div>
              </div>
              {t.detail && <p className="small ink2 mt-8 pre">{t.detail}</p>}
              {t.contact && <a className="btn btn-outline btn-sm mt-8" href={`tel:${t.contact.replace(/\s/g, "")}`}><Phone size={12} />{t.contact}</a>}
              {t.result && <p className="small mt-8"><b>Reported:</b> {t.result}</p>}
              {!["done", "cancelled"].includes(t.status) && (
                <div className="row mt-12">
                  {t.status === "todo" && <button className="btn btn-outline btn-sm" onClick={() => patch(t, { status: "in_progress" })}><Play size={12} />On my way</button>}
                  {t.options?.length ? t.options.map((o: any) => <button key={o.id} className="btn btn-outline btn-sm" onClick={() => patch(t, { status: "done", chosen: o.id })}>{o.label}</button>) : (
                    <button className="btn btn-primary btn-sm" onClick={() => { const r = prompt("What did you do / find? (optional)") || undefined; patch(t, { status: "done", result: r }); }}><Check size={12} />Done</button>
                  )}
                  <button className="btn btn-ghost btn-sm" onClick={() => { const r = prompt("What is blocking you?"); if (r) patch(t, { status: "blocked", blockedReason: r }); }}><Ban size={12} />Blocked</button>
                </div>
              )}
              <div className="tiny muted mt-8">{t.case.id} · {t.case.title}</div>
            </div>
          );
        })}
        {data && !data.tasks.length && <div className="panel mt-16 small muted">No tasks for {who}.</div>}
      </div>
    </div>
  );
}
