import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Check, Ban, Play as PlayIcon, Send, Sparkles, Search, AlertTriangle, ShieldAlert, Users, Wand2, Phone, PhoneOff, Plus, ChevronDown, Clock, CircleDot, Bot, Lightbulb, BookOpen, Euro, Zap, Camera } from "lucide-react";
import { useOps } from "./Shell";
import { api, useData, hhmm, dueLabel, whenRel, dayShort } from "../../lib/api";
import { Team, PrioChip, Prio, Scope, Spinner, useToast, TEAM_META, STATUS_LABEL } from "../../components/ui";
import { VoiceSession } from "../../lib/voice";

const PRIO_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
const FLAG_LABEL: Record<string, string> = { child: "child", health: "health", awaiting_reply: "guest waiting", review_risk: "review risk", broken_promise: "broken promise", unit_blocked: "flat blocked", guest_update_overdue: "update overdue", needs_human: "needs a person", danger: "danger", third_complaint: "3rd complaint", we_promised_it: "we promised it", backup_code_sent: "code sent" };

export default function Cases() {
  const { state, v } = useOps();
  const { id } = useParams();
  const nav = useNavigate();
  const [filter, setFilter] = useState("open");
  const [q, setQ] = useState("");
  const cases = useMemo(() => {
    let list = state.cases as any[];
    if (filter === "open") list = list.filter((c) => c.status !== "closed");
    if (filter === "reply") list = list.filter((c) => c.flags.includes("awaiting_reply") || c.flags.includes("guest_update_overdue"));
    if (filter === "urgent") list = list.filter((c) => c.priority === "urgent" && c.status !== "closed");
    if (filter === "gc") list = list.filter((c) => c.baton.team === "guest_comm" && c.status !== "closed");
    if (filter === "radar") list = list.filter((c) => c.source === "radar");
    if (filter === "closed") list = list.filter((c) => c.status === "closed");
    if (q) list = list.filter((c) => (c.title + c.summary + c.scope.label).toLowerCase().includes(q.toLowerCase()));
    return [...list].sort((a, b) => PRIO_RANK[a.priority] - PRIO_RANK[b.priority] || (a.baton.due ?? Infinity) - (b.baton.due ?? Infinity));
  }, [state.cases, filter, q]);

  useEffect(() => {
    if (!id && cases[0]) nav(`/ops/case/${cases[0].id}`, { replace: true });
  }, [id, cases.length]);

  const awaiting = state.cases.filter((c: any) => c.flags.includes("awaiting_reply")).length;
  return (
    <div className="cases">
      <aside className="case-list">
        <div className="case-list-head">
          <div className="row between">
            <span className="h3">Cases</span>
            <span className="label">{cases.length} shown</span>
          </div>
          <div className="row mt-8" style={{ position: "relative" }}>
            <Search size={14} style={{ position: "absolute", left: 10 }} className="muted" />
            <input className="input" style={{ paddingLeft: 30, height: 34, borderRadius: 999 }} placeholder="Search guest, flat, problem" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="filters">
            {[["open", "Open"], ["reply", `Needs reply${awaiting ? ` ${awaiting}` : ""}`], ["urgent", "Urgent"], ["gc", "Baton: GC"], ["radar", "Radar"], ["closed", "Closed"]].map(([k, l]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
            ))}
          </div>
          {awaiting > 0 && <CatchUp n={awaiting} />}
        </div>
        <div className="scroll" style={{ flex: 1 }}>
          {cases.map((c) => {
            const d = dueLabel(c.baton.due, state.now);
            return (
              <div key={c.id} className="case-item" aria-current={c.id === id} onClick={() => nav(`/ops/case/${c.id}`)}>
                <div className="row" style={{ alignItems: "flex-start" }}>
                  <Prio p={c.priority} />
                  <div className="grow" style={{ marginTop: -4 }}>
                    <div className="t">{c.title}</div>
                    <div className="row wrap mt-8" style={{ gap: 6 }}>
                      <Team team={c.baton.team} person={c.baton.person} compact />
                      {d.text && <span className={`sla ${d.cls}`}><Clock size={10} style={{ verticalAlign: -1 }} /> {d.text}</span>}
                    </div>
                    <div className="row wrap mt-8" style={{ gap: 4 }}>
                      <Scope level={c.scope.level} />
                      {c.source === "radar" && <span className="chip chip-brand">radar</span>}
                      {c.flags.filter((f: string) => FLAG_LABEL[f]).slice(0, 3).map((f: string) => <span key={f} className={`chip ${["awaiting_reply", "guest_update_overdue", "danger", "broken_promise"].includes(f) ? "chip-red" : ""}`}>{FLAG_LABEL[f]}</span>)}
                      {c.status === "closed" && <span className="chip chip-green">closed</span>}
                      {c.status === "fixed" && <span className="chip chip-green">fixed</span>}
                    </div>
                  </div>
                  <span className="label">{c.id}</span>
                </div>
              </div>
            );
          })}
          {!cases.length && <div className="empty">Nothing here.</div>}
        </div>
      </aside>
      {id ? <CaseDetail id={id} v={v} now={state.now} /> : <div className="empty">Select a case</div>}
    </div>
  );
}

function CatchUp({ n }: { n: number }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <button className="btn btn-brand btn-sm mt-12" style={{ width: "100%" }} disabled={busy} onClick={async () => {
      setBusy(true);
      try { const r = await api("/api/ops/inbox/catch-up", { method: "POST" }); toast(`AI replied to ${r.replied} waiting guests`); }
      catch (e: any) { toast(e.message); } finally { setBusy(false); }
    }}>{busy ? <Spinner /> : <Bot size={14} />}Let the AI answer all {n} waiting guests</button>
  );
}

// ======================================================================== case detail
function CaseDetail({ id, v, now }: { id: string; v: number; now: number }) {
  const { data, reload } = useData<any>(`/api/ops/case/${id}`, v);
  const [tab, setTab] = useState<"tasks" | "chat" | "timeline">("tasks");
  const [draft, setDraft] = useState<{ resId: string; text: string; translation?: string } | null>(null);
  const toast = useToast();
  useEffect(() => { setDraft(null); }, [id]);
  useEffect(() => { if (data?.case?.flags?.includes("awaiting_reply")) setTab("chat"); }, [id, !!data]);
  if (!data) return <div className="empty"><Spinner /></div>;
  const c = data.case;
  const d = dueLabel(c.baton.due, now);

  async function patch(body: any) {
    try { await api(`/api/ops/case/${c.id}`, { method: "PATCH", body }); reload(); } catch (e: any) { toast(e.message); }
  }

  return (
    <>
      <section className="case-detail">
        <div className="case-head">
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="label-ink">{c.id}</span>
            <PrioChip p={c.priority} />
            <span className="chip chip-outline">{STATUS_LABEL[c.status]}</span>
            <Scope level={c.scope.level} label={c.scope.label} />
            <span className="chip">{c.source === "radar" ? "found by radar" : c.source === "inbox" ? "from inbox" : c.source}</span>
            <div className="grow" />
            <span className="label">SLA {whenRel(c.slaDue, now)}</span>
          </div>
          <h2 className="h2 mt-12 balance">{c.title}</h2>
          <p className="ink2 mt-8 small" style={{ maxWidth: 820 }}>{c.summary}</p>
          {c.flags.length > 0 && <div className="row wrap mt-8" style={{ gap: 4 }}>{c.flags.filter((f: string) => FLAG_LABEL[f]).map((f: string) => <span key={f} className="chip">{FLAG_LABEL[f]}</span>)}</div>}
          <div className="baton-bar">
            <span className="baton-icon"><Zap size={18} /></span>
            <div style={{ minWidth: 0 }}>
              <span className="label">Who acts next (the baton)</span>
              <div className="row wrap" style={{ gap: 8, marginTop: 2 }}>
                <span className="strong" style={{ fontSize: 16 }}>{TEAM_META[c.baton.team]?.label}{c.baton.person ? ` · ${c.baton.person}` : ""}</span>
              </div>
              <div className="small" style={{ opacity: 0.75 }}>{c.baton.reason}</div>
            </div>
            <div className="col" style={{ alignItems: "flex-end", gap: 6 }}>
              {d.text && <span className={`sla ${d.cls}`} style={{ color: d.cls === "sla-bad" ? "#ff8a80" : d.cls ? "#fdb022" : undefined }}>{d.text}</span>}
              <div className="row" style={{ gap: 4 }}>
                {c.status !== "fixed" && c.status !== "closed" && <button className="btn btn-sm" style={{ background: "rgba(255,255,255,0.12)", color: "inherit" }} onClick={() => patch({ status: "fixed" })}>Fix confirmed</button>}
                {c.status !== "closed" && <button className="btn btn-sm btn-brand" onClick={() => patch({ status: "closed" })}>Close</button>}
              </div>
            </div>
          </div>
          {c.guest && (
            <div className="row mt-12 small" style={{ gap: 10 }}>
              <span className="label" style={{ whiteSpace: "nowrap" }}>What the guest sees</span>
              <span className="row" style={{ gap: 3 }}>{c.guest.steps.map((s: string, i: number) => <span key={i} title={s} style={{ width: 22, height: 4, borderRadius: 4, background: i <= c.guest.current ? "var(--ink)" : "var(--line-2)" }} />)}</span>
              <span className="ink2 ellipsis">"{c.guest.message}"</span>
            </div>
          )}
        </div>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === "tasks"} onClick={() => setTab("tasks")}>Who does what · {c.tasks.filter((t: any) => !["done", "cancelled"].includes(t.status)).length}/{c.tasks.length}</button>
          <button role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")}>Conversation{data.conversations.length > 1 ? `s · ${data.conversations.length}` : ""}</button>
          <button role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>What happened · {c.timeline.length}</button>
        </div>
        <div className="case-body">
          {tab === "tasks" && <Tasks c={c} now={now} reload={reload} />}
          {tab === "chat" && <Conversations c={c} data={data} draft={draft} setDraft={setDraft} reload={reload} />}
          {tab === "timeline" && <Timeline c={c} />}
        </div>
      </section>
      <Copilot data={data} now={now} onDraft={(dft) => { setDraft(dft); setTab("chat"); }} />
    </>
  );
}

function Tasks({ c, now, reload }: { c: any; now: number; reload: () => void }) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [nt, setNt] = useState({ title: "", team: "pm", assignee: "", dueInHours: 2 });
  const [stepUp, setStepUp] = useState<{ t: any; body: any; to: string; demoCode?: string; amount: number } | null>(null);
  async function patch(t: any, body: any) {
    try { await api(`/api/ops/task/${t.id}`, { method: "PATCH", body }); reload(); }
    catch (e: any) {
      if (e.status === 428 && e.data?.stepUp) setStepUp({ t, body, to: e.data.to, demoCode: e.data.demoCode, amount: e.data.amount });
      else toast(e.message);
    }
  }
  const order: Record<string, number> = { in_progress: 0, todo: 1, blocked: 2, done: 3, cancelled: 4 };
  const tasks = [...c.tasks].sort((a, b) => order[a.status] - order[b.status] || (a.due ?? 0) - (b.due ?? 0));
  const byTeam = Object.entries(c.tasks.reduce((m: any, t: any) => { if (!["done", "cancelled"].includes(t.status)) m[t.team] = (m[t.team] || 0) + 1; return m; }, {}));
  return (
    <div>
      {byTeam.length > 0 && (
        <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
          <span className="label">Still to do:</span>
          {byTeam.map(([team, n]: any) => <span key={team} className="row" style={{ gap: 4 }}><Team team={team} compact /><span className="mono small">×{n}</span></span>)}
        </div>
      )}
      {tasks.map((t) => {
        const d = dueLabel(t.due, now);
        const next = t.status === "todo" ? "in_progress" : t.status === "in_progress" ? "done" : t.status === "blocked" ? "in_progress" : "todo";
        return (
          <div className="task" key={t.id} data-s={t.status}>
            <button className="task-check" data-s={t.status} title={`Mark ${next.replace("_", " ")}`} onClick={() => patch(t, { status: next })}>
              {t.status === "done" ? <Check size={13} /> : t.status === "blocked" ? <Ban size={11} /> : null}
            </button>
            <div style={{ minWidth: 0 }}>
              <div className="task-title">{t.title}</div>
              <div className="row wrap mt-4" style={{ gap: 6 }}>
                <Team team={t.team} person={t.assignee} />
                {t.contact && <span className="chip mono"><Phone size={10} />{t.contact}</span>}
                {d.text && !["done", "cancelled"].includes(t.status) && <span className={`sla ${d.cls}`}>{d.text}</span>}
                {t.status === "blocked" && <span className="chip chip-red">{t.blockedReason}</span>}
              </div>
              {t.detail && <p className="small ink2 mt-8 pre">{t.detail}</p>}
              {t.result && <p className="small mt-8"><b>Result:</b> {t.result}</p>}
              {t.options?.length > 0 && (
                <div className="row wrap mt-8" style={{ gap: 6 }}>
                  {t.options.map((o: any) => (
                    <button key={o.id} className="opt" aria-pressed={t.chosen === o.id} onClick={() => patch(t, { chosen: o.id, status: "done" })}>
                      <span className="strong">{o.label}</span>{o.detail && <span className="tiny ink2" style={{ color: t.chosen === o.id ? "#121212" : undefined }}>{o.detail}</span>}
                    </button>
                  ))}
                </div>
              )}
              {t.rule && <div className="tiny muted mt-8 mono">rule · {t.rule}</div>}
            </div>
            <div className="row" style={{ gap: 2 }}>
              {!["done", "cancelled", "blocked"].includes(t.status) && <button className="icon-btn" title="Blocked" onClick={() => { const r = prompt("What is it waiting for?"); if (r) patch(t, { status: "blocked", blockedReason: r }); }}><Ban size={14} /></button>}
              {t.status === "todo" && <button className="icon-btn" title="Start" onClick={() => patch(t, { status: "in_progress" })}><PlayIcon size={14} /></button>}
            </div>
          </div>
        );
      })}
      {stepUp && <StepUp s={stepUp} onClose={() => setStepUp(null)} onDone={() => { setStepUp(null); reload(); toast("Approved with 2FA"); }} />}
      {!adding ? (
        <button className="btn btn-ghost btn-sm mt-12" onClick={() => setAdding(true)}><Plus size={14} />Add work order</button>
      ) : (
        <form className="panel mt-12 col" onSubmit={async (e) => { e.preventDefault(); await api(`/api/ops/case/${c.id}/task`, { body: nt }).then(() => { setAdding(false); setNt({ ...nt, title: "" }); reload(); }).catch((e) => toast(e.message)); }}>
          <input className="input" placeholder="What needs to happen?" value={nt.title} onChange={(e) => setNt({ ...nt, title: e.target.value })} autoFocus />
          <div className="row">
            <select className="select" value={nt.team} onChange={(e) => setNt({ ...nt, team: e.target.value })}>
              {Object.entries(TEAM_META).filter(([k]) => !["ai_agent", "guest"].includes(k)).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </select>
            <input className="input" placeholder="Person (optional)" value={nt.assignee} onChange={(e) => setNt({ ...nt, assignee: e.target.value })} />
            <select className="select" style={{ width: 120 }} value={nt.dueInHours} onChange={(e) => setNt({ ...nt, dueInHours: Number(e.target.value) })}>
              {[0.25, 1, 2, 4, 24].map((h) => <option key={h} value={h}>in {h < 1 ? "15m" : `${h}h`}</option>)}
            </select>
          </div>
          <div className="row"><button className="btn btn-primary btn-sm" disabled={!nt.title}>Add</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(false)}>Cancel</button></div>
        </form>
      )}
    </div>
  );
}

/** Step-up 2FA: approving money above the GC limit needs a fresh Vonage code. */
function StepUp({ s, onClose, onDone }: { s: any; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await api(`/api/ops/task/${s.t.id}`, { method: "PATCH", body: { ...s.body, otp: code } }); onDone(); }
    catch (e: any) { setErr(e.message); setCode(""); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <form className="modal-card" onSubmit={submit} role="dialog" aria-label="Confirm approval">
        <span className="eyebrow">Step-up verification</span>
        <h3 className="h3 mt-8">Approve {s.amount} € above your limit</h3>
        <p className="small ink2 mt-8">This is more than Guest Communication may give alone ({"<"}= 120 € / 15% of the stay). Confirm it is you: {s.demoCode ? <>demo code <b className="mono">{s.demoCode}</b></> : <>Vonage sent an SMS to <b className="mono">{s.to}</b> (a call follows if you don't enter it).</>}</p>
        <input className="input otp mt-12" autoFocus inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        {err && <p className="small mt-8" style={{ color: "var(--red)" }}>{err}</p>}
        <div className="row mt-12">
          <button className="btn btn-primary" disabled={busy || code.length < 4}>{busy ? <Spinner /> : <ShieldAlert size={14} />}Confirm approval</button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </>
  );
}

function Conversations({ c, data, draft, setDraft, reload }: any) {
  const convs = data.conversations;
  const [sel, setSel] = useState<string>(c.primaryReservationId || convs[0]?.resId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const toast = useToast();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (draft) { setSel(draft.resId); setText(draft.text); } }, [draft]);
  const conv = convs.find((x: any) => x.resId === sel) || convs[0];
  useEffect(() => { end.current?.scrollIntoView(); }, [conv?.messages?.length, sel]);
  if (!conv) return <div className="empty">No guest conversation on this case.<span className="small">Radar cases about a building or the portfolio talk to teams, not guests.</span></div>;
  async function makeDraft() {
    setBusy("draft");
    try { const d = await api(`/api/ops/case/${c.id}/draft`, { body: { resId: conv.resId } }); setText(d.text); setDraft({ resId: conv.resId, text: d.text, translation: d.translation }); }
    catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }
  async function send() {
    setBusy("send");
    try { await api(`/api/ops/case/${c.id}/send`, { body: { resId: conv.resId, text } }); setText(""); setDraft(null); reload(); toast("Sent"); }
    catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }
  return (
    <div className="col gap-12">
      {convs.length > 1 && (
        <div className="filters" style={{ marginTop: 0 }}>{convs.map((x: any) => <button key={x.resId} aria-pressed={x.resId === conv.resId} onClick={() => setSel(x.resId)}>{x.guest}</button>)}</div>
      )}
      <div className="row small ink2" style={{ gap: 8 }}><Users size={14} />{conv.guest} · {conv.unit} · {conv.arrival} → {conv.departure} · {conv.channel} · <span className="mono">{String(conv.lang).toUpperCase()}</span></div>
      <div className="convo">
        {conv.messages.map((m: any) => {
          const cls = m.isIncoming ? "msg-guest" : m.sentBy === "Baton AI" ? "msg-ai" : m.isAutomation || m.sentBy === "Auto-reply" ? "msg-auto" : "msg-staff";
          return (
            <div key={m.id} className={`msg ${cls}`}>
              {(m.attachments || []).filter((a: any) => typeof a === "string" && a.startsWith("photo:")).map((a: string) => <img key={a} className="msg-photo" src={`/api/ops/photo/${a.slice(6)}`} alt="Guest photo" />)}
              {m.body}
              {(() => {
                const other = (m.attachments || []).filter((a: any) => !(typeof a === "string" && a.startsWith("photo:"))).map((a: any) => (typeof a === "string" ? a : a?.description || a?.type || "attachment"));
                return other.length > 0 ? <div className="tiny mt-4">📎 {other.join(" · ")}</div> : null;
              })()}
              <div className="msg-meta">{m.isIncoming ? conv.guest : m.sentBy || "Arbio"} · {dayShort(new Date(m.date).getTime())} {hhmm(new Date(m.date).getTime())}</div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <div className="card" style={{ padding: 12, position: "sticky", bottom: 0 }}>
        {draft?.translation && draft.resId === conv.resId && <p className="tiny ink2" style={{ marginBottom: 6 }}><b>EN:</b> {draft.translation}</p>}
        <textarea className="textarea" style={{ minHeight: 80, border: 0, padding: 4, boxShadow: "none" }} placeholder={`Reply to ${conv.guest}…`} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row between">
          <button className="btn btn-outline btn-sm" onClick={makeDraft} disabled={!!busy}>{busy === "draft" ? <Spinner /> : <Wand2 size={13} />}Draft from playbook</button>
          <button className="btn btn-primary btn-sm" onClick={send} disabled={!text.trim() || !!busy}>{busy === "send" ? <Spinner /> : <Send size={13} />}Send as you</button>
        </div>
      </div>
    </div>
  );
}

function Timeline({ c }: { c: any }) {
  return (
    <div className="tl">
      {[...c.timeline].reverse().map((t: any, i: number) => (
        <div key={i} className="tl-item" data-k={t.kind}>
          <div className="row" style={{ gap: 8 }}>
            <span className="mono small">{dayShort(t.at)} {hhmm(t.at)}</span>
            <span className="label">{t.actor}</span>
          </div>
          <div className="small mt-4">{t.text}</div>
          {t.why && <div className="why">Why: {t.why}</div>}
        </div>
      ))}
    </div>
  );
}

// ======================================================================== copilot
function Copilot({ data, now, onDraft }: { data: any; now: number; onDraft: (d: any) => void }) {
  const c = data.case;
  const cp = data.copilot;
  const [brief, setBrief] = useState<{ text: string; source: string } | null>(null);
  const [loading, setLoading] = useState("");
  const toast = useToast();
  useEffect(() => {
    setBrief(null);
    let live = true;
    api(`/api/ops/case/${c.id}/brief`, { method: "POST" }).then((b) => live && setBrief(b)).catch(() => {});
    return () => { live = false; };
  }, [c.id]);

  async function draft() {
    if (!c.primaryReservationId) return;
    setLoading("draft");
    try { const d = await api(`/api/ops/case/${c.id}/draft`, { body: { resId: c.primaryReservationId } }); onDraft({ resId: c.primaryReservationId, text: d.text, translation: d.translation }); }
    catch (e: any) { toast(e.message); } finally { setLoading(""); }
  }

  const doneSteps = new Set(c.tasks.filter((t: any) => t.status === "done").map((t: any) => t.team));
  return (
    <aside className="copilot">
      <div className="copilot-head">
        <span className="avatar" style={{ width: 28, height: 28 }}><Sparkles size={14} /></span>
        <div className="grow"><div className="strong">Copilot</div><div className="label">{cp.playbook?.name || c.type}</div></div>
        {c.primaryReservationId && <button className="btn btn-primary btn-sm" onClick={draft} disabled={!!loading}>{loading ? <Spinner /> : <Wand2 size={13} />}Draft reply</button>}
      </div>
      <div className="copilot-body">
        <div className="cp-block" style={{ background: "var(--bg-2)", borderColor: "transparent" }}>
          <div className="label"><Bot size={12} />Brief {brief && <span className="chip" style={{ height: 18 }}>{brief.source}</span>}</div>
          {brief ? <p className="small pre">{brief.text}</p> : <div className="row small muted"><Spinner />Reading the case…</div>}
        </div>

        {cp.triage && <TriageBlock t={cp.triage} />}

        {cp.photos?.length > 0 && (
          <div className="cp-block">
            <div className="label"><Camera size={12} />Guest photos · Decision 1 + Gemini 4</div>
            {cp.photos.map((p: any) => (
              <div className="cp-photo" key={p.id}>
                <a href={`/api/ops/photo/${p.id}`} target="_blank" rel="noreferrer"><img src={`/api/ops/photo/${p.id}`} alt={p.caption} /></a>
                <div>
                  <div className="row wrap" style={{ gap: 4 }}>
                    <span className="chip chip-ink">{p.kind.replace(/_/g, " ")} {Math.round(p.kindP * 100)}%</span>
                    <span className={`chip ${p.severity >= 2.4 ? "chip-red" : p.severity >= 1.5 ? "chip-amber" : ""}`}>severity {p.severity.toFixed(1)}/3</span>
                    {p.healthRisk > 0.4 && <span className="chip chip-red">health risk {Math.round(p.healthRisk * 100)}%</span>}
                    {p.matchesText < 0.4 && <span className="chip chip-amber">doesn't match the text</span>}
                  </div>
                  <p className="tiny ink2 mt-4">{p.caption}</p>
                </div>
              </div>
            ))}
          </div>
        )}

        {cp.conflicts.length > 0 && cp.conflicts.map((k: any, i: number) => (
          <div className="conflict" key={i}>
            <div className="row strong small"><AlertTriangle size={14} />Sources disagree: {k.fact}</div>
            {k.values.map((x: any, j: number) => <div key={j} className="tiny mt-4 mono">{x.value} <span className="muted">· {x.source}{x.date ? ` · ${x.date.slice(0, 10)}` : ""}</span></div>)}
            <p className="tiny mt-8">{k.advice}</p>
          </div>
        ))}

        {cp.compensation && (
          <div className="cp-block">
            <div className="label"><Euro size={12} />Compensation (playbook limits)</div>
            <div className="row between"><span className="h2 mono">{cp.compensation.suggestedEur} €</span><span className="chip">{cp.compensation.suggestedPct}% of stay</span></div>
            <p className="tiny ink2 mt-8">{cp.compensation.reason}. Approver: <b>{cp.compensation.approver === "guest_comm" ? "you (GC, within limits)" : cp.compensation.approver === "guest_experience" ? "Guest Experience" : "senior + Finance"}</b>. GC limit {cp.compensation.limits.gcMaxEur} € / {cp.compensation.limits.gcMaxPctOfStay}%.{cp.compensation.offeredEur ? ` Offered: ${cp.compensation.offeredEur} €.` : ""}</p>
          </div>
        )}

        {cp.playbook && (
          <div className="cp-block">
            <div className="label"><BookOpen size={12} />Playbook steps</div>
            {cp.playbook.steps.map((s: any, i: number) => (
              <div key={i} className="step-check">
                <CircleDot size={14} style={{ color: TEAM_META[s.team]?.color, marginTop: 2 }} />
                <span>{s.title}</span>
                <span className="tiny mono muted">{TEAM_META[s.team]?.short}</span>
              </div>
            ))}
            <div className="divider mt-8" />
            <div className="label mt-8" style={{ marginBottom: 4 }}><ShieldAlert size={12} />Never</div>
            {cp.playbook.neverDo.map((n: string, i: number) => <div key={i} className="small" style={{ padding: "2px 0" }}>✕ {n}</div>)}
          </div>
        )}

        {cp.playbook?.tips?.length > 0 && (
          <div className="cp-block" style={{ borderColor: "color-mix(in srgb, var(--brand) 80%, #121212 10%)" }}>
            <div className="label"><Lightbulb size={12} />What you should know</div>
            {cp.playbook.tips.map((t: string, i: number) => <p key={i} className="small" style={{ padding: "3px 0" }}>{t}</p>)}
          </div>
        )}

        <LiveAssist c={c} />

        <div className="cp-block">
          <div className="label">Facts · with source</div>
          {cp.facts.map((f: any, i: number) => (
            <div className="fact" key={i}><span className="label" style={{ fontSize: 10 }}>{f.label}</span><span>{f.value} <span className="tiny muted">· {f.source}</span></span></div>
          ))}
        </div>

        {cp.lookupLive ? <Lookup c={c} suggestions={cp.lookups} /> : cp.lookups?.length > 0 && <WorthChecking items={cp.lookups} />}

        <div className="cp-block">
          <div className="label">Rules that apply</div>
          {cp.rules.map((r: any) => <div className="rule" key={r.id}><span className="mono tiny muted">{r.id}</span><span>{r.text}</span></div>)}
        </div>

        <div className="cp-block">
          <div className="label">Who is available now ({hhmm(now)})</div>
          {cp.availability.map((a: any) => (
            <div key={a.team} className="row between small" style={{ padding: "3px 0" }}>
              <Team team={a.team} person={a.who} compact />
              <span className={a.open ? "" : "muted"}>{a.note}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}

const SIGNAL_LABEL: Record<string, string> = { danger: "danger", child: "child affected", health: "health", cold: "cold", wants_move: "wants to move", wants_money: "wants money back", wants_cancel: "wants to cancel", confirms_fixed: "says it's fixed", tried_fix: "already tried the fix", work_call: "needs it for work" };

/** Gemini Decision 1: the calibrated triage behind the AI's last move on this case. */
function TriageBlock({ t }: { t: any }) {
  const bar = (p: number, strong?: boolean) => (
    <span style={{ flex: 1, height: 6, borderRadius: 6, background: "var(--bg-3)", overflow: "hidden" }}>
      <span style={{ display: "block", height: "100%", width: `${Math.round(p * 100)}%`, background: strong ? "var(--ink)" : "var(--muted)" }} />
    </span>
  );
  const sig = Object.entries(t.signals || {}).filter(([, p]: any) => p >= 0.2).sort((a: any, b: any) => b[1] - a[1]);
  return (
    <div className="cp-block">
      <div className="label"><Zap size={12} />Triage · Gemini Decision 1 {t.ms ? <span className="chip" style={{ height: 18 }}>{t.ms} ms</span> : null}</div>
      <p className="tiny ink2 ellipsis" title={t.message}>"{t.message}"</p>
      <div className="col mt-8" style={{ gap: 5 }}>
        {(t.alternatives || []).map((a: any, i: number) => (
          <div key={a.type} className="row small" style={{ gap: 8 }}>
            <span style={{ width: 112 }} className={i === 0 ? "strong" : "ink2"}>{a.type.replace(/_/g, " ")}</span>
            {bar(a.p, i === 0)}
            <span className="mono tiny" style={{ width: 34, textAlign: "right" }}>{Math.round(a.p * 100)}%</span>
          </div>
        ))}
      </div>
      <div className="row wrap mt-8" style={{ gap: 4 }}>
        <span className="chip">urgency {t.urgency?.toFixed(1)}/3</span>
        <span className="chip">{t.sentiment}</span>
        <span className="chip">{String(t.language).toUpperCase()}</span>
        {sig.map(([k, p]: any) => <span key={k} className={`chip ${p > 0.5 ? "chip-amber" : ""}`}>{SIGNAL_LABEL[k] || k} {Math.round(p * 100)}%</span>)}
      </div>
      {t.confidence < 0.4 && <p className="tiny mt-8" style={{ color: "var(--amber)" }}>Below the hand-over threshold: a person decides.</p>}
    </div>
  );
}

/** Without a search key: the playbook's look-up ideas, each one click away in a new tab. */
function WorthChecking({ items }: { items: string[] }) {
  return (
    <div className="cp-block">
      <div className="label"><Search size={12} />Worth checking outside our data</div>
      <div className="col mt-8" style={{ gap: 6 }}>
        {items.map((s) => <a key={s} className="small" href={`https://www.google.com/search?q=${encodeURIComponent(s)}`} target="_blank" rel="noreferrer noopener">{s} ↗</a>)}
      </div>
    </div>
  );
}

function Lookup({ c, suggestions }: { c: any; suggestions: string[] }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { setRes(null); setQ(""); }, [c.id]);
  async function run(query: string) {
    if (!query.trim()) return;
    setQ(query); setBusy(true);
    try { setRes(await api("/api/ops/lookup", { body: { query, caseId: c.id } })); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="cp-block">
      <div className="label"><Search size={12} />Look it up · Tavily</div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(q); }}>
        <input className="input" style={{ height: 32, padding: "4px 10px" }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Vodafone outage 12047" />
        <button className="btn btn-outline btn-sm" disabled={busy}>{busy ? <Spinner /> : "Go"}</button>
      </form>
      {suggestions?.length > 0 && <div className="row wrap mt-8" style={{ gap: 4 }}>{suggestions.map((s) => <button key={s} className="chip chip-outline" style={{ height: "auto", padding: "3px 8px", textTransform: "none", fontFamily: "var(--font)", fontSize: 12, whiteSpace: "normal", textAlign: "left" }} onClick={() => run(s)}>{s}</button>)}</div>}
      {res?.disabled && <p className="tiny muted mt-8">Set TAVILY_API_KEY on the server to search the web.</p>}
      {res?.limited && <p className="tiny mt-8" style={{ color: "var(--amber)" }}>{res.note}</p>}
      {res?.answer && <p className="small mt-8" style={{ background: "var(--bg-2)", padding: 8, borderRadius: 8 }}>{res.answer}</p>}
      {res?.results?.map((r: any, i: number) => (
        <div className="lookup-res" key={i}><a href={r.url} target="_blank" rel="noreferrer noopener">{r.title}</a><div className="tiny ink2 mt-4">{r.content.slice(0, 180)}…</div></div>
      ))}
    </div>
  );
}

/** Live assist: listens to a call (or takes pasted text) and suggests what to say, look up and avoid. */
function LiveAssist({ c }: { c: any }) {
  const [on, setOn] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [partial, setPartial] = useState("");
  const [tips, setTips] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const sess = useRef<VoiceSession | null>(null);
  const toast = useToast();
  useEffect(() => () => sess.current?.stop(), []);
  useEffect(() => { setTips(null); setTranscript(""); stop(); }, [c.id]);

  async function assist(t: string) {
    if (!t.trim()) return;
    setBusy(true);
    try { setTips(await api(`/api/ops/case/${c.id}/assist`, { body: { transcript: t } })); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  function listen() {
    if (!c.primaryReservationId) { toast("No guest on this case"); return; }
    const s = new VoiceSession(c.primaryReservationId, "en", {
      onPartial: setPartial,
      onTurn: (t) => {
        setPartial("");
        setTranscript((prev) => { const next = (prev ? prev + "\n" : "") + t; assist(next); return next; });
        s.stop();
        if (sess.current === s) setTimeout(() => on && listen(), 50);
      },
      onError: (m) => { toast(m); stop(); },
    });
    sess.current = s;
    s.start().catch(() => stop());
  }
  function start() { setOn(true); listen(); }
  function stop() { setOn(false); sess.current?.stop(); sess.current = null; setPartial(""); }

  return (
    <div className="cp-block" style={{ borderColor: on ? "var(--ink)" : undefined }}>
      <div className="row between">
        <div className="label" style={{ margin: 0 }}><Phone size={12} />Live call assist</div>
        <button className={`btn btn-sm ${on ? "btn-brand" : "btn-outline"}`} onClick={on ? stop : start}>{on ? <><PhoneOff size={12} />Stop</> : <><Phone size={12} />Listen</>}</button>
      </div>
      {on && <p className="small mt-8"><span className="pulse">●</span> {partial || "Listening to the call…"}</p>}
      <textarea className="textarea mt-8" style={{ minHeight: 60, fontSize: 13 }} placeholder="Or paste what the guest says on the phone…" value={transcript} onChange={(e) => setTranscript(e.target.value)} />
      <button className="btn btn-ghost btn-sm mt-8" onClick={() => assist(transcript)} disabled={busy || !transcript.trim()}>{busy ? <Spinner /> : <Sparkles size={12} />}Suggest</button>
      {tips && (
        <div className="col mt-8" style={{ gap: 6 }}>
          {tips.say?.map((s: string, i: number) => <div key={i} className="small" style={{ background: "color-mix(in srgb, var(--brand) 45%, transparent)", padding: 8, borderRadius: 8 }}>Say: {s}</div>)}
          {tips.warnings?.map((s: string, i: number) => <div key={i} className="small" style={{ background: "var(--amber-bg)", padding: 8, borderRadius: 8 }}>⚠ {s}</div>)}
          {tips.lookups?.map((s: string, i: number) => <div key={i} className="tiny ink2">Look up: {s}</div>)}
        </div>
      )}
    </div>
  );
}
