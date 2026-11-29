import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ExternalLink, RotateCcw, Send, ShieldAlert, Sparkles, UserRound } from "lucide-react";
import { api, useData, useLiveVersion, dueLabel, hhmm } from "../lib/api";
import { Logo, Spinner, Team, TEAM_META, useToast } from "../components/ui";

/** Who the guest is in each demo story, and what they could say. */
const STORIES = [
  { key: "any", label: "Any problem", rsv: "rsv-844fbcc19919", hint: "A guest with no history. Type anything, in any language.",
    examples: ["There is a smell of gas in the kitchen", "Can we get a baby cot for our 1 year old?", "Das WLAN funktioniert nicht", "I found cockroaches in the kitchen", "Can we check out at 2pm?"] },
  { key: "locked", label: "Locked out at night", rsv: "rsv-198d6c3f0eda", hint: "Daniel arrives at 23:47 with 8% battery.",
    examples: ["The door of the apartment does not open, my code is not working"] },
  { key: "mould", label: "Mould and a child", rsv: "rsv-02979f46a940", hint: "Camille: use \"Send the mould photo\" in the chat on the left.",
    examples: ["There is black mould in the bathroom and my daughter has asthma"] },
  { key: "cold", label: "No heating", rsv: "rsv-3eeb36b503f1", hint: "Anna and her son have had no heating since this morning.",
    examples: ["Any news? It is getting colder."] },
];

export default function Live() {
  const me = useData<any>("/api/auth/me");
  if (!me.data) return <div className="empty"><Spinner /></div>;
  if (!me.data.loggedIn) {
    return (
      <div className="empty">
        <Logo sub="for Arbio" />
        <h1 className="h2 mt-16">See the guest and the Arbio team side by side</h1>
        <p className="ink2">The team's side needs a staff login.</p>
        <Link to="/login?next=/live" className="btn btn-primary mt-8">Log in <ArrowRight size={14} /></Link>
      </div>
    );
  }
  return <LiveView />;
}

function LiveView() {
  const [story, setStory] = useState(STORIES[0]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const toast = useToast();
  const v = useLiveVersion("/api/ops/stream");
  const { data: state } = useData<any>("/api/ops/state", v);

  // the case this guest is talking about: their most recently changed case
  const caseId = useMemo(() => {
    const mine = (state?.cases || []).filter((c: any) => c.primaryReservationId === story.rsv || c.scope?.reservationIds?.includes(story.rsv));
    return mine.sort((a: any, b: any) => b.updatedAt - a.updatedAt)[0]?.id as string | undefined;
  }, [state, story.rsv]);

  async function send(t: string) {
    if (!t.trim()) return;
    setSending(true);
    try { await api(`/api/guest/${story.rsv}/message`, { body: { text: t } }); setText(""); }
    catch (e: any) { toast(e.message); }
    finally { setSending(false); }
  }
  async function reset() {
    if (!confirm("Start Saturday 10:00 again? This resets the demo for everyone.")) return;
    await api("/api/ops/clock", { body: { action: "reset" } });
    setFrameKey((k) => k + 1);
  }

  return (
    <div className="live">
      <header className="live-top">
        <Link to="/"><Logo sub="Live" /></Link>
        <div className="live-stories">
          {STORIES.map((s) => (
            <button key={s.key} className={`btn btn-sm ${s.key === story.key ? "btn-primary" : "btn-outline"}`} onClick={() => { setStory(s); setFrameKey((k) => k + 1); }}>{s.label}</button>
          ))}
        </div>
        <div className="row gap-12">
          <span className="label hide-sm">{state ? `Sat ${hhmm(state.now)}` : ""}</span>
          <button className="btn btn-ghost btn-sm" onClick={reset} title="Start Saturday 10:00 again"><RotateCcw size={13} />Reset</button>
          <Link to="/ops" className="btn btn-ghost btn-sm">Ops console</Link>
        </div>
      </header>

      <div className="live-body">
        <section className="live-guest">
          <div className="label row gap-4"><UserRound size={12} />What the guest sees</div>
          <div className="live-phone">
            <iframe key={`${story.rsv}-${frameKey}`} src={`/guest/${story.rsv}?chat=1`} title="Guest page" allow="microphone; autoplay" />
          </div>
        </section>

        <section className="live-team">
          <div className="label row gap-4"><Sparkles size={12} />What the Arbio team sees</div>
          <form className="live-ask" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Write as the guest: any problem, any language…" />
            <button className="btn btn-primary" disabled={sending || !text.trim()}>{sending ? <Spinner /> : <Send size={14} />}Send</button>
          </form>
          <p className="small muted mt-8">{story.hint}</p>
          <div className="row wrap mt-8" style={{ gap: 6 }}>
            {story.examples.map((x) => <button key={x} className="chip chip-outline live-example" disabled={sending} onClick={() => send(x)}>{x}</button>)}
          </div>
          {caseId ? <CaseStory id={caseId} rsv={story.rsv} v={v} now={state?.now ?? Date.now()} /> : (
            <div className="live-empty mt-24">
              <p className="h3">Nothing yet.</p>
              <p className="ink2 mt-8">Send a message as the guest. You will see what the AI understood, what it told the guest, and which team has to act next.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function CaseStory({ id, rsv, v, now }: { id: string; rsv: string; v: number; now: number }) {
  const { data } = useData<any>(`/api/ops/case/${id}`, v);
  if (!data) return <div className="mt-24"><Spinner /></div>;
  const c = data.case;
  const tri = data.copilot?.triage;
  const msgs = (data.conversations || []).find((x: any) => x.resId === rsv)?.messages || [];
  const lastOut = [...msgs].reverse().find((m: any) => !m.isIncoming);
  const open = (c.tasks || []).filter((t: any) => !["done", "cancelled"].includes(t.status));
  const people = open.filter((t: any) => t.team !== "ai_agent");
  const emergency = c.type === "emergency";
  const unsure = tri && tri.confidence < 0.4;
  const outcome = emergency ? { cls: "chip-red", icon: <ShieldAlert size={12} />, text: "Safety first: a person calls within 5 minutes" }
    : people.length ? { cls: "chip-amber", icon: null, text: `Handed to ${TEAM_META[c.baton?.team]?.label || "a colleague"}` }
    : { cls: "chip-green", icon: null, text: "Solved by the AI" };
  const due = dueLabel(c.baton?.due, now);
  const sig = tri?.signals ? Object.entries(tri.signals).filter(([, p]: any) => p >= 0.5).map(([k]) => k.replace(/_/g, " ")) : [];

  return (
    <div className="live-case fade-in mt-16">
      <div className="row between wrap" style={{ gap: 8 }}>
        <h2 className="h3">{c.title}</h2>
        <span className={`chip ${outcome.cls}`}>{outcome.icon}{outcome.text}</span>
      </div>

      <div className="live-step">
        <span className="live-n">1</span>
        <div style={{ flex: 1 }}>
          <div className="label">What the AI understood</div>
          {tri ? (
            <>
              <p className="mt-4">"{tri.message}"</p>
              <div className="live-conf mt-8">
                <span className="live-bar"><i style={{ width: `${Math.round(tri.confidence * 100)}%` }} /></span>
                <span className="small mono">{Math.round(tri.confidence * 100)}% sure it is <b>{String(tri.caseType).replace(/_/g, " ")}</b>{tri.alternatives?.[1] ? <span className="muted"> · next guess {String(tri.alternatives[1].type).replace(/_/g, " ")} {Math.round(tri.alternatives[1].p * 100)}%</span> : null}</span>
              </div>
              <p className="small ink2 mt-4">
                {unsure ? "Not sure enough, so a person decides. " : ""}
                Language {String(tri.language || "").toUpperCase()} · urgency {tri.urgency != null ? `${Number(tri.urgency).toFixed(1)} of 3` : "–"}{sig.length ? ` · ${sig.join(", ")}` : ""}
              </p>
            </>
          ) : <p className="small ink2 mt-4">Found by Baton in the data, before the guest wrote.</p>}
        </div>
      </div>

      <div className="live-step">
        <span className="live-n">2</span>
        <div style={{ flex: 1 }}>
          <div className="label">What the guest was told</div>
          {lastOut ? <p className="live-reply mt-8">{lastOut.body}<span className="tiny muted mt-4">{lastOut.sentBy || "Arbio"} · {hhmm(new Date(lastOut.date).getTime())}</span></p> : <p className="small ink2 mt-4">Nothing yet.</p>}
        </div>
      </div>

      <div className="live-step">
        <span className="live-n">3</span>
        <div style={{ flex: 1 }}>
          <div className="label">Who does what next</div>
          {c.baton?.team && c.baton.team !== "closed" ? (
            <div className="live-baton mt-8">
              <Team team={c.baton.team} person={c.baton.person} />
              <span className="small">{c.baton.reason}</span>
              {due.text && <span className={`small mono ${due.cls}`}>due {due.text}</span>}
            </div>
          ) : <p className="small ink2 mt-4">Nobody: the case is done.</p>}
          {open.filter((t: any) => t.title !== c.baton?.reason).length > 0 && (
            <ul className="live-tasks mt-8">
              {open.filter((t: any) => t.title !== c.baton?.reason).slice(0, 5).map((t: any) => (
                <li key={t.id}><span className="small">{t.title}</span><span className="tiny muted">{TEAM_META[t.team]?.label}{t.assignee ? ` · ${t.assignee}` : ""}</span></li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <a className="btn btn-outline btn-sm mt-16" href={`/ops/case/${c.id}`} target="_blank" rel="noreferrer">Open the full case with the copilot <ExternalLink size={12} /></a>
    </div>
  );
}
