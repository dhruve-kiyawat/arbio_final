import { Link } from "react-router-dom";
import { ArrowRight, MessageCircle, LayoutGrid, Eye, Smartphone } from "lucide-react";
import { Logo } from "../components/ui";

export default function Landing() {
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
          A guest writes. The AI fixes what it can and tells the guest what happens next. Whatever it cannot fix goes to exactly one team, with everything prepared.
        </p>
      </section>
      <div className="landing-grid">
        <Link to="/live" className="entry entry-brand">
          <span className="label">Start here</span>
          <Eye size={26} />
          <h3 className="h2">Watch it live</h3>
          <p style={{ opacity: 0.8 }}>The guest's phone and the Arbio team's screen side by side. Type any problem as a guest and watch the AI answer, and the right team get the next step.</p>
          <span className="go">Open the live view <ArrowRight size={14} /></span>
        </Link>
        <Link to="/guest" className="entry">
          <span className="label">I am a guest</span>
          <MessageCircle size={26} />
          <h3 className="h2">Talk to Arbio</h3>
          <p className="ink2">Open a real booking from the data and chat, send a photo, or call. The AI checks the lock, the calendar and the cleaning plan before it answers.</p>
          <span className="go">Pick a guest <ArrowRight size={14} /></span>
        </Link>
        <Link to="/ops" className="entry entry-dark">
          <span className="label">I am on the Arbio team</span>
          <LayoutGrid size={26} />
          <h3 className="h2">Team console</h3>
          <p style={{ opacity: 0.75 }}>Every open case, who has to act next, a copilot that prepares the reply, problems found before guests complain, and a replay of the weekend.</p>
          <span className="go">Log in <ArrowRight size={14} /></span>
        </Link>
      </div>
      <div style={{ marginTop: "auto", borderTop: "1px solid var(--line)", padding: "18px clamp(20px,4vw,40px)" }} className="row between">
        <span className="label">All data is the invented Arbio data pack · snapshot Sat 28.11.2026 10:00</span>
        <Link to="/ops/field" className="label row gap-4"><Smartphone size={12} /> Field app</Link>
      </div>
    </div>
  );
}
