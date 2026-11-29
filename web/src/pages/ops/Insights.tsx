import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, AlertCircle, CircleDot, ShieldCheck, ClipboardList, Table2 } from "lucide-react";
import { useOps } from "./Shell";
import { api, useData, hhmm, dayShort } from "../../lib/api";
import { Spinner, useToast } from "../../components/ui";

const fmtMin = (m: number | null) => (m == null ? "–" : m < 1 ? "<1 min" : m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);

/** One horizontal bar per row. Single series → one hue, value at the bar end, hover tooltip, table view. */
function BarList({ title, sub, rows, unit, stacked }: {
  title: string; sub: string; unit: string;
  rows: { key: string; label: string; value: number; overdue?: number; tip: string }[];
  stacked?: boolean;
}) {
  const [hover, setHover] = useState<{ x: number; y: number; tip: string } | null>(null);
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="card card-pad chart" onMouseLeave={() => setHover(null)}>
      <div className="row between">
        <div><h3 className="h3">{title}</h3><p className="small muted mt-4">{sub}</p></div>
        <button className={`btn btn-sm ${table ? "btn-primary" : "btn-outline"}`} onClick={() => setTable(!table)} aria-pressed={table}><Table2 size={12} />Table</button>
      </div>
      {stacked && !table && (
        <div className="row mt-12 small" style={{ gap: 14 }}>
          <span className="row" style={{ gap: 6 }}><i className="swatch" style={{ background: "var(--ink)" }} />on time</span>
          <span className="row" style={{ gap: 6 }}><i className="swatch" style={{ background: "var(--red)" }} /><AlertCircle size={12} />overdue</span>
        </div>
      )}
      {table ? (
        <table className="data-table mt-12">
          <thead><tr><th>Team</th><th>{unit}</th>{stacked && <th>overdue</th>}</tr></thead>
          <tbody>{rows.map((r) => <tr key={r.key}><td>{r.label}</td><td className="mono">{r.value}</td>{stacked && <td className="mono">{r.overdue}</td>}</tr>)}</tbody>
        </table>
      ) : (
        <div className="hbars mt-12">
          {rows.map((r) => {
            const late = stacked ? r.overdue || 0 : 0;
            const onTime = r.value - late;
            return (
              <div key={r.key} className="bar-row" onMouseMove={(e) => setHover({ x: e.clientX, y: e.clientY, tip: r.tip })}>
                <span className="bar-label">{r.label}</span>
                <span className="bar-track">
                  {onTime > 0 && <span className="bar-fill" style={{ width: `${(onTime / max) * 100}%`, borderRadius: late ? "0" : undefined }} />}
                  {late > 0 && <span className="bar-fill bar-late" style={{ width: `${(late / max) * 100}%` }} />}
                </span>
                <span className="bar-value mono">{r.value}{unit === "hours" ? " h" : ""}</span>
              </div>
            );
          })}
          {!rows.length && <p className="small muted">Nothing yet. Run the replay.</p>}
        </div>
      )}
      {hover && <div className="chart-tip" style={{ left: hover.x + 12, top: hover.y + 12 }}>{hover.tip}</div>}
    </section>
  );
}

export default function Insights() {
  const { v, state } = useOps();
  const { data } = useData<any>("/api/ops/insights", v);
  const [handover, setHandover] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const nav = useNavigate();
  if (!data) return <div className="empty"><Spinner /></div>;

  async function prepare() {
    setBusy(true);
    try { setHandover(await api("/api/ops/handover", { body: { hours: 12 } })); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function own(id: string) {
    try { await api(`/api/ops/case/${id}/own`, { method: "POST" }); setHandover({ ...handover, items: handover.items.map((i: any) => (i.caseId === id ? { ...i, owned: true } : i)) }); }
    catch (e: any) { toast(e.message); }
  }

  const tiles = [
    { v: fmtMin(data.response.medianMin), l: "median wait for an answer", s: `${data.response.answered} guest messages since Sat 10:00 · p90 ${fmtMin(data.response.p90Min)}` },
    { v: `${data.replies.aiShare}%`, l: "of replies by the AI", s: `${data.replies.ai} AI · ${data.replies.staff} colleagues` },
    { v: String(data.prevented), l: "incidents prevented", s: "\"If…\" events that did not happen" },
    { v: `${data.cases.closed}/${data.cases.closed + data.cases.open}`, l: "cases closed", s: data.cases.medianCloseH != null ? `median ${data.cases.medianCloseH} h to close` : "none closed yet" },
  ];
  return (
    <div className="scroll" style={{ height: "100%" }}>
      <div className="pb-wrap">
        <span className="eyebrow">Insights · since Sat 10:00 · now {dayShort(state.now)} {hhmm(state.now)}</span>
        <h1 className="h1 mt-16" style={{ fontSize: 52 }}>Who held the baton, and for how long.</h1>
        <div className="tiles mt-24">
          {tiles.map((t) => (
            <div key={t.l} className="tile"><span className="tile-v mono">{t.v}</span><span className="label mt-8">{t.l}</span><span className="tiny muted mt-4">{t.s}</span></div>
          ))}
        </div>
        <div className="charts mt-24">
          <BarList
            title="Baton time by team" sub="Hours a team was the one that had to act next, summed over all cases." unit="hours"
            rows={data.hold.map((h: any) => ({ key: h.team, label: h.label, value: h.hours, tip: `${h.label}: ${h.hours} h holding the baton · holds ${h.holdingNow} open case${h.holdingNow === 1 ? "" : "s"} now` }))}
          />
          <BarList
            title="Open work orders by team" sub="What each team still has to do. Overdue in red." unit="open" stacked
            rows={data.tasks.map((t: any) => ({ key: t.team, label: t.label, value: t.open, overdue: t.overdue, tip: `${t.label}: ${t.open} open · ${t.overdue} overdue` }))}
          />
        </div>

        <section className="card card-pad mt-24">
          <div className="row between wrap" style={{ gap: 12 }}>
            <div>
              <h2 className="h2">Shift handover</h2>
              <p className="small muted mt-4">HOW_WE_WORK §11.6: at the end of a shift every case is solved, contained or open, and the next team confirms it owns it.</p>
            </div>
            <button className="btn btn-primary" onClick={prepare} disabled={busy}>{busy ? <Spinner /> : <ClipboardList size={14} />}Prepare handover</button>
          </div>
          {handover && (
            <div className="mt-16 fade-in">
              <div className="row wrap" style={{ gap: 6 }}>
                <span className="chip chip-red"><AlertCircle size={11} />{handover.counts.open} open</span>
                <span className="chip chip-amber"><CircleDot size={11} />{handover.counts.contained} contained</span>
                <span className="chip chip-green"><CheckCircle2 size={11} />{handover.counts.solved} solved</span>
                <span className="chip">{handover.source === "gemini" ? "written by Gemini 4" : "rules"}</span>
              </div>
              <p className="pre mt-12 panel">{handover.summary}</p>
              <div className="mt-12">
                {handover.items.map((i: any) => (
                  <div key={i.caseId} className="handover-row">
                    <span className={`chip ${i.state === "open" ? "chip-red" : i.state === "contained" ? "chip-amber" : "chip-green"}`}>{i.state === "open" ? <AlertCircle size={11} /> : i.state === "contained" ? <CircleDot size={11} /> : <CheckCircle2 size={11} />}{i.state}</span>
                    <button className="grow" style={{ textAlign: "left" }} onClick={() => nav(`/ops/case/${i.caseId}`)}>
                      <div className="small strong">{i.title}</div>
                      <div className="tiny ink2">{i.owner}{i.person ? ` · ${i.person}` : ""}{i.next ? ` · next: ${i.next}` : ""}</div>
                    </button>
                    {i.state !== "solved" && (i.owned ? <span className="chip chip-green"><ShieldCheck size={11} />owned</span> : <button className="btn btn-outline btn-sm" onClick={() => own(i.caseId)}>Confirm I own it</button>)}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
        <div style={{ height: 60 }} />
      </div>
    </div>
  );
}
