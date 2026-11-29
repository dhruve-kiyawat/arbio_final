import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate, useOutletContext, Link } from "react-router-dom";
import { Inbox, Columns3, Radar as RadarIcon, BookOpen, History, Smartphone, Play, Pause, SkipForward, RotateCcw, FastForward, LogOut, BarChart3, Eye } from "lucide-react";
import { api, useData, useLiveVersion, dayShort, hhmm } from "../../lib/api";
import { Logo, Spinner, useToast } from "../../components/ui";

export interface OpsCtx { state: any; reload: () => void; me: any; v: number }
export const useOps = () => useOutletContext<OpsCtx>();

export default function OpsShell() {
  const nav = useNavigate();
  const toast = useToast();
  const { data: me } = useData<any>("/api/auth/me");
  const v = useLiveVersion("/api/ops/stream");
  const { data: state, error, reload } = useData<any>(me?.loggedIn ? "/api/ops/state" : null, v);
  const [busy, setBusy] = useState("");

  useEffect(() => { if (me && !me.loggedIn) nav("/login"); }, [me]);
  useEffect(() => { if (error?.status === 401) nav("/login"); }, [error]);

  async function clock(action: string, extra: any = {}) {
    setBusy(action);
    try { await api("/api/ops/clock", { body: { action, ...extra } }); reload(); }
    catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }

  if (!me || !state) return <div className="empty"><Spinner size={20} /><span className="label">Loading Saturday 10:00…</span></div>;
  const s = state.stats;
  const r = state.replay;
  const nextEv = r.next?.[0];
  return (
    <div className="ops">
      <header className="ops-top">
        <Link to="/"><Logo /></Link>
        <div className="clock" title="Simulated time. The data snapshot is Sat 28.11.2026 10:00 (Berlin).">
          <button className="icon-btn" onClick={() => clock(r.playing ? "pause" : "play")} aria-label={r.playing ? "Pause" : "Play"}>{r.playing ? <Pause size={15} /> : <Play size={15} />}</button>
          <span className="time"><b>{hhmm(state.now)}</b> <span className="muted">{dayShort(state.now)}</span></span>
          <button className="icon-btn" title={nextEv ? `Jump to next event: ${hhmm(nextEv.at)} ${nextEv.by}` : "No more events"} onClick={() => clock("next")} disabled={!!busy}>{busy === "next" ? <Spinner /> : <SkipForward size={15} />}</button>
          <button className="icon-btn" title="+1 hour" onClick={() => clock("advance", { minutes: 60 })} disabled={!!busy}>{busy === "advance" ? <Spinner /> : <FastForward size={15} />}</button>
          <button className="icon-btn" title="Reset to Sat 10:00" onClick={() => { if (confirm("Reset the world to Saturday 10:00?")) clock("reset"); }}><RotateCcw size={14} /></button>
        </div>
        <button className="toggle hide-sm" data-on={r.autoStaff} onClick={() => clock("", { autoStaff: !r.autoStaff })} title="Simulated colleagues work their tasks at the due time. Off = see what happens when nobody acts.">
          <i />Auto-staff
        </button>
        {nextEv && <span className="small muted hide-sm ellipsis" style={{ maxWidth: 260 }}>Next: <span className="mono">{hhmm(nextEv.at)}</span> {nextEv.by}{nextEv.conditional ? " (if…)" : ""}</span>}
        <div className="grow" />
        <div className="row hide-sm" style={{ gap: 0 }}>
          <div className="stat"><span className="v">{s.openCases}</span><span className="label">Open</span></div>
          <div className="stat"><span className="v" style={{ color: s.urgent ? "var(--red)" : undefined }}>{s.urgent}</span><span className="label">Urgent</span></div>
          <div className="stat"><span className="v">{s.aiReplies}</span><span className="label">AI replies</span></div>
          <div className="stat"><span className="v" style={{ background: "var(--brand)", color: "#121212", padding: "0 4px", borderRadius: 4 }}>{s.prevented}</span><span className="label">Prevented</span></div>
        </div>
        <div className="row" style={{ borderLeft: "1px solid var(--line)", paddingLeft: 12 }}>
          <span className="small hide-sm">{me.name}</span>
          <button className="icon-btn" title="Log out" onClick={async () => { await api("/api/auth/logout", { method: "POST" }); nav("/login"); }}><LogOut size={15} /></button>
        </div>
      </header>
      <div className="ops-body">
        <nav className="ops-nav" aria-label="Ops">
          <Link to="/live" className="nav-live" title="Live view: the guest and the team side by side"><Eye size={19} /><span className="nav-name">Live</span></Link>
          <NavLink to="/ops" end className={({ isActive }) => (isActive || location.pathname.startsWith("/ops/case") ? "active" : "")}><Inbox size={19} />{s.awaitingReply > 0 && <span className="badge">{s.awaitingReply}</span>}<span className="nav-name">Cases</span></NavLink>
          <NavLink to="/ops/board" title="Baton board: every open case in the lane of the team that must act next"><Columns3 size={19} /><span className="nav-name">Who's on it</span></NavLink>
          <NavLink to="/ops/radar" title="Radar: problems found in the data before any guest complained"><RadarIcon size={19} /><span className="badge">{s.radar}</span><span className="nav-name">Found early</span></NavLink>
          <NavLink to="/ops/replay" title="Replay Saturday and Sunday, event by event"><History size={19} /><span className="nav-name">Replay</span></NavLink>
          <NavLink to="/ops/insights" title="Insights and the shift handover"><BarChart3 size={19} /><span className="nav-name">Insights</span></NavLink>
          <NavLink to="/ops/playbook" title="The playbook: what to do in every kind of case"><BookOpen size={19} /><span className="nav-name">Playbook</span></NavLink>
          <NavLink to="/ops/field" title="Field app for technicians and cleaners"><Smartphone size={19} /><span className="nav-name">Field app</span></NavLink>
        </nav>
        <main className="ops-main">
          <Outlet context={{ state, reload, me, v } satisfies OpsCtx} />
        </main>
      </div>
    </div>
  );
}
