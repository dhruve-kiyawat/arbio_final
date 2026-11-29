import { Link } from "react-router-dom";
import { ArrowRight, MessageCircle, LayoutGrid, Radar, Smartphone } from "lucide-react";
import { Logo } from "../components/ui";
import { useData } from "../lib/api";

export default function Landing() {
  const { data: integ } = useData<any>("/api/integrations");
  const items = [
    { k: "gemini", name: "Google Gemini", what: "Decision 1 triages every guest message as calibrated probabilities (low confidence → a person). Gemini 4 writes replies in the guest's language and runs the copilot.", on: integ?.gemini?.enabled, extra: integ?.gemini?.enabled ? `triage ${integ.gemini.decisionModel || "-"} · replies + copilot ${integ.gemini.fastModel} · handover ${integ.gemini.model}` : undefined },
    { k: "vonage", name: "Vonage Verify", what: "2FA for staff login and before the agent reveals a door or key box code to a guest.", on: integ?.vonage?.enabled, extra: integ?.vonage?.enabled && !integ?.vonage?.staffPhone ? "public demo: codes appear on screen" : undefined },
    { k: "gradium", name: "Gradium voice", what: "Guests can talk to the agent: realtime speech-to-text and a natural voice back.", on: integ?.gradium?.enabled },
    { k: "clickhouse", name: "ClickHouse", what: "Every case change, baton hand-over, message and triage is streamed in; Insights computes who held the baton with window functions.", on: integ?.clickhouse?.ready },
    { k: "aikido", name: "Aikido", what: "Repository scanned for secrets, SAST, dependencies and licences. npm audit: 0 vulnerabilities.", on: true, extra: "static scan · repo arbio_final" },
  ];
  return (
    <div className="landing">
      <div className="landing-top">
        <Logo sub="for Arbio" />
        <div className="row gap-12">
          <Link to="/ops/playbook" className="btn btn-ghost btn-sm hide-sm">Playbook</Link>
          <Link to="/login" className="btn btn-primary btn-sm">Ops login</Link>
        </div>
      </div>
      <section className="landing-hero">
        <span className="eyebrow">Big Berlin Hack · Arbio track</span>
        <h1 className="h1 mt-24 balance" style={{ maxWidth: 1100 }}>Every guest problem has one baton. Baton always knows who holds it.</h1>
        <p className="mt-24 ink2" style={{ fontSize: 19, maxWidth: 720, lineHeight: 1.45 }}>
          An AI agent that fixes what it can, a copilot for the colleague who takes over, and cases that rewrite their own work orders when the world changes. Built on a written-down playbook, because knowing the data is not the same as knowing the next move.
        </p>
      </section>
      <div className="landing-grid">
        <Link to="/guest" className="entry">
          <span className="label">Layer 1 · Guest</span>
          <MessageCircle size={26} />
          <h3 className="h2">Talk to Arbio</h3>
          <p className="ink2">Open a real reservation from the data pack and chat or speak with the agent. It checks locks, calendars and the cleaning plan before it answers.</p>
          <span className="go">Pick a guest <ArrowRight size={14} /></span>
        </Link>
        <Link to="/ops" className="entry entry-dark">
          <span className="label">Layer 2 + 3 · Ops</span>
          <LayoutGrid size={26} />
          <h3 className="h2">Ops console</h3>
          <p style={{ opacity: 0.75 }}>Cases, the baton board, the copilot, and a replay of Saturday 28 November from 10:00 with every event from the situations.</p>
          <span className="go">Log in with 2FA <ArrowRight size={14} /></span>
        </Link>
        <Link to="/ops/radar" className="entry entry-brand">
          <span className="label">Before anyone complains</span>
          <Radar size={26} />
          <h3 className="h2">Radar</h3>
          <p style={{ opacity: 0.8 }}>A dying lock battery before a midnight arrival. A double booking. A door code that only changed in an email. Found in the data at 10:00.</p>
          <span className="go">See what it found <ArrowRight size={14} /></span>
        </Link>
      </div>
      <div className="integr">
        {items.map((i) => (
          <div key={i.k}>
            <div className="row between">
              <span className="label-ink">{i.name}</span>
              <span className={`chip ${i.on ? "chip-green" : ""}`}>{i.on ? "live" : "fallback"}</span>
            </div>
            <p className="small ink2 mt-8">{i.what}</p>
            {i.extra && <p className="tiny muted mt-4 mono">{i.extra}</p>}
          </div>
        ))}
      </div>
      <div style={{ marginTop: "auto", borderTop: "1px solid var(--line)", padding: "18px clamp(20px,4vw,40px)" }} className="row between">
        <span className="label">All data is the invented Arbio data pack · snapshot Sat 28.11.2026 10:00</span>
        <Link to="/ops/field" className="label row gap-4"><Smartphone size={12} /> Field app</Link>
      </div>
    </div>
  );
}
