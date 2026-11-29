import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { ShieldCheck, ArrowRight } from "lucide-react";
import { api } from "../lib/api";
import { Logo, Spinner } from "../components/ui";

export default function Login() {
  const nav = useNavigate();
  const [step, setStep] = useState<"pw" | "otp">("pw");
  const [email, setEmail] = useState("lena.hartmann@arbio.example");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [info, setInfo] = useState<any>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitPw(e: React.FormEvent) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const r = await api("/api/auth/login", { body: { email, password } });
      setInfo(r); setStep("otp");
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  async function submitOtp(e: React.FormEvent) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      await api("/api/auth/verify", { body: { code } });
      const next = new URLSearchParams(window.location.search).get("next") || "";
      nav(next.startsWith("/") && !next.startsWith("//") ? next : "/ops");
    } catch (e: any) { setErr(e.message); setCode(""); } finally { setBusy(false); }
  }

  return (
    <div className="login">
      <div className="login-art">
        <Link to="/"><span className="logo" style={{ color: "inherit" }}><span className="logo-mark" style={{ background: "var(--brand)" }}><i style={{ background: "#121212" }} /></span>Baton</span></Link>
        <div>
          <span className="label">Ops console</span>
          <h1 className="h1 mt-16" style={{ fontSize: 56 }}>Saturday, 10:00.<br />18 cases are already waiting.</h1>
          <p className="mt-24" style={{ opacity: 0.7, maxWidth: 440 }}>Staff accounts open the guest data, access codes and money decisions. A second factor is required: a one-time code by SMS through Vonage Verify.</p>
        </div>
        <span className="label">Password · SMS code · access</span>
      </div>
      <div className="login-form">
        {step === "pw" ? (
          <form onSubmit={submitPw}>
            <span className="eyebrow">Step 1 of 2</span>
            <h2 className="h2">Log in</h2>
            <label className="label mt-8">Work email</label>
            <input className="input" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
            <label className="label">Password</label>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="Demo password: arbio-demo" />
            {err && <p className="small" style={{ color: "var(--red)" }}>{err}</p>}
            <button className="btn btn-primary btn-lg mt-8" disabled={busy || !password}>{busy ? <Spinner /> : null}Continue <ArrowRight size={14} /></button>
            <p className="tiny muted">Any colleague email from people.json works, e.g. marek.nowak@arbio.example (night phone).</p>
          </form>
        ) : (
          <form onSubmit={submitOtp}>
            <span className="eyebrow">Step 2 of 2 · two-factor</span>
            <h2 className="h2">Enter the code</h2>
            <div className="panel row gap-12">
              <ShieldCheck size={20} />
              <span className="small">
                {info?.channel === "vonage-sms" ? <>Vonage Verify sent a 6-digit code by SMS to <b className="mono">{info?.to}</b>.</> : <>Demo mode (no Vonage keys or phone set): your code is <b className="mono">{info?.demoCode}</b>.</>}
              </span>
            </div>
            <input className="input otp" inputMode="numeric" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            {err && <p className="small" style={{ color: "var(--red)" }}>Access denied: {err}</p>}
            <button className="btn btn-primary btn-lg" disabled={busy || code.length < 4}>{busy ? <Spinner /> : <ShieldCheck size={14} />}Verify and enter</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setStep("pw"); setCode(""); }}>Start again</button>
          </form>
        )}
      </div>
    </div>
  );
}
