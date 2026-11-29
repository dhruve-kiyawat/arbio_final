import { useMemo, useState } from "react";
import { Play, Pause, SkipForward, CheckCircle2, XCircle, Circle, RotateCcw, FastForward } from "lucide-react";
import { useOps } from "./Shell";
import { api, hhmm, dayShort, ymd } from "../../lib/api";
import { useToast, Spinner } from "../../components/ui";

const TITLES: Record<string, string> = {
  S01: "Heating stops, cold Saturday", S02: "Late arrival at the studio", S03: "Mould, child with asthma", S04: "Cold shower in flat 21",
  S05: "Five friends arrive by car", S06: "Stay longer, come earlier", S07: "One more week?", S08: "New booking Kanalblick 1.2",
  S09: "Internet down before a call", S10: "Neighbours called the police", S11: "Bites in the bed", S12: "An old promise", S13: "Can I bring my dog?", S14: "Questions in Italian",
};

export default function Replay() {
  const { state, reload } = useOps();
  const toast = useToast();
  const [sit, setSit] = useState("all");
  const [busy, setBusy] = useState("");
  const r = state.replay;
  const events = useMemo(() => r.events.filter((e: any) => sit === "all" || e.situation === sit), [r.events, sit]);
  const byDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const e of events) { const d = ymd(e.at); m.set(d, [...(m.get(d) || []), e]); }
    return [...m.entries()];
  }, [events]);
  const counts = { fired: r.events.filter((e: any) => e.state === "fired").length, skipped: r.events.filter((e: any) => e.state === "skipped").length, pending: r.events.filter((e: any) => e.state === "pending").length };

  async function clock(action: string, extra: any = {}) {
    setBusy(action);
    try { await api("/api/ops/clock", { body: { action, ...extra } }); reload(); } catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }

  return (
    <div className="scroll" style={{ height: "100%" }}>
      <div className="timeline-day">
        <span className="eyebrow">Replay</span>
        <h1 className="h1 mt-16" style={{ fontSize: 52 }}>Saturday, as it happens.</h1>
        <p className="ink2 mt-16" style={{ maxWidth: 760 }}>
          Every "what can still happen" event of the 14 situations, at its time. Guest messages go to the AI agent. Technician calls, emails and device events change the cases.
          Events that start with "If" fire only when their condition is true in this world, so when Baton acted in time they are skipped and counted as prevented.
        </p>
        <div className="row wrap mt-24" style={{ gap: 10 }}>
          <button className="btn btn-primary" onClick={() => clock(r.playing ? "pause" : "play")}>{r.playing ? <Pause size={14} /> : <Play size={14} />}{r.playing ? "Pause" : "Play the day"}</button>
          <button className="btn btn-outline" onClick={() => clock("next")} disabled={!!busy}>{busy === "next" ? <Spinner /> : <SkipForward size={14} />}Next event</button>
          <button className="btn btn-brand" onClick={() => clock("to", { at: "2026-11-29T12:00:00+01:00" })} disabled={!!busy} title="Plays every event up to Sunday 12:00 (takes a minute or two with live AI)">{busy === "to" ? <><Spinner />Running the day…</> : <><FastForward size={14} />Run to Sunday 12:00</>}</button>
          <select className="select" style={{ width: 160, height: 36, padding: "0 10px", borderRadius: 999 }} value={r.speed} onChange={(e) => clock("", { speed: Number(e.target.value) })}>
            {[10, 30, 60, 120].map((s) => <option key={s} value={s}>{s} min / second</option>)}
          </select>
          <button className="toggle" data-on={r.autoStaff} onClick={() => clock("", { autoStaff: !r.autoStaff })}><i />Auto-staff {r.autoStaff ? "on" : "off (nobody acts)"}</button>
          <button className="btn btn-ghost btn-sm" onClick={() => { if (confirm("Reset to Sat 10:00?")) clock("reset"); }}><RotateCcw size={13} />Reset</button>
          <div className="grow" />
          <span className="chip chip-ink">{counts.fired} happened</span>
          <span className="chip chip-brand">{counts.skipped} did not happen</span>
          <span className="chip">{counts.pending} ahead</span>
        </div>
        <div className="filters mt-16">
          <button aria-pressed={sit === "all"} onClick={() => setSit("all")}>All</button>
          {Object.keys(TITLES).map((k) => <button key={k} aria-pressed={sit === k} onClick={() => setSit(k)} title={TITLES[k]}>{k}</button>)}
        </div>
        {sit !== "all" && <p className="h3 mt-16">{sit} · {TITLES[sit]}</p>}

        {byDay.map(([day, evs]) => (
          <div key={day} className="mt-24">
            <div className="label" style={{ borderBottom: "1px solid var(--line-2)", paddingBottom: 8 }}>{dayShort(new Date(day + "T12:00:00").getTime())}</div>
            {evs.map((e: any) => {
              const isNow = e.state === "pending" && e === r.events.find((x: any) => x.state === "pending");
              return (
                <div key={e.key} className="ev" data-state={e.state} style={isNow ? { boxShadow: "inset 3px 0 0 var(--brand)", paddingLeft: 8 } : undefined}>
                  <span className="mono">{hhmm(e.at)}</span>
                  <span className="chip">{e.situation}</span>
                  <div>
                    <div className="row" style={{ gap: 6 }}><span className="label">{e.kind.replace("_", " ")} · {e.by}</span></div>
                    <div className="mt-4" style={{ textDecorationLine: e.state === "skipped" ? "line-through" : "none", textDecorationColor: "var(--line-2)" }}>{e.text}</div>
                    {e.reason && <div className="why">{e.reason}</div>}
                  </div>
                  <span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                    {e.state === "fired" && <><CheckCircle2 size={15} /><span className="label">happened</span></>}
                    {e.state === "skipped" && <><XCircle size={15} style={{ color: "var(--green)" }} /><span className="label">did not happen</span></>}
                    {e.state === "pending" && <><Circle size={15} className="muted" /><span className="label">{e.conditional ? "if…" : "ahead"}</span></>}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
        <div style={{ height: 60 }} />
      </div>
    </div>
  );
}
