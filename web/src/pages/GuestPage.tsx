import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUp, Mic, MicOff, X, MessageCircle, Copy, ChevronRight, Wifi, KeyRound, ShieldCheck, Volume2, VolumeX, Sparkles, Camera, Phone, PhoneOff } from "lucide-react";
import { toJpeg } from "../lib/image";
import { api, useData, useLiveVersion, dateLong, hhmm, initials } from "../lib/api";
import { Logo, Spinner, useToast } from "../components/ui";
import { VoiceSession, speak, stopSpeaking, StreamingSpeaker } from "../lib/voice";

// Prompts that match each situation in the data pack, so the demo is one tap away.
const SUGGEST: Record<string, string[]> = {
  "rsv-198d6c3f0eda": ["The door of the apartment does not open. The keypad blinks red. I am standing in the staircase with my suitcase.", "Flight delayed, I will be there around 23:40."],
  "rsv-3eeb36b503f1": ["Any news? It is getting colder. The heater only warms the living room.", "Our son has a runny nose now. Can you book us a hotel for tonight?"],
  "rsv-02979f46a940": ["Any news? We are going out for the day, please tell us before 18:00 what will happen."],
  "rsv-03585cf0370c": ["Any update? We would like to shower before going out."],
  "rsv-7d4f21c4d58c": ["We are at the garage on Kanalgasse. Where is the remote?", "A full trash bag in the kitchen, the beds in the second room are not made, only 3 towels for 5 people.", "The washing machine does not work, there is a paper on it saying 'defekt'."],
  "rsv-20f03ee86992": ["Hallo, können wir nun bis 13 Uhr bleiben oder nicht? Wir müssen packen.", "Der Rauchmelder piept immer noch. Dürfen wir die Batterie rausnehmen?"],
  "rsv-a461f8854adb": ["Unsere Tochter ist müde und der Hund muss raus. Gibt es eine Antwort?"],
  "rsv-42e3c5922f83": ["Hi, could you confirm today? My company needs to approve the cost by Monday.", "If it has to be another apartment: I need a proper desk and a stable internet connection."],
  "rsv-c3c3c18f9dec": ["Still nothing. Is there anything else I can try?", "It is back."],
  "rsv-7cb7747f20b4": ["Hey, a police officer came last night because of noise. It was just a dinner for 6 people, nothing crazy."],
  "rsv-3a2725a885d0": ["I booked a hotel for tonight myself (148 EUR). I expect you to pay for it and refund my last night."],
  "rsv-4008fed7aa7f": ["No answer yet. I am writing my review tonight."],
  "rsv-972e641d2606": ["Falls kein Hund erlaubt ist, möchte ich kostenlos stornieren."],
  "rsv-0a334b7e3d49": ["E sarebbe possibile avere anche un seggiolone? Grazie!"],
  "rsv-640448e63676": ["Hi, I arrive tomorrow at 11:00 by train, can I leave my luggage in the apartment before check-in?"],
  "rsv-e4c67947410e": ["Hi, we land on Dec 3 at 18:00, how do we get the keys?"],
};

// Demo photos (generated for the demo, the data pack only describes them in words).
const SAMPLE_PHOTO: Record<string, { file: string; label: string; text: string }> = {
  "rsv-02979f46a940": { file: "mould", label: "Send the mould photo", text: "Here is a photo of the bathroom ceiling." },
  "rsv-3eeb36b503f1": { file: "boiler", label: "Send a photo of the boiler", text: "This is what the boiler shows." },
  "rsv-3a2725a885d0": { file: "bedbugs", label: "Send the photo of the mattress", text: "Here are photos of the bites and the bugs." },
  "rsv-7d4f21c4d58c": { file: "messy", label: "Send a photo of the bedroom", text: "This is how we found the second bedroom." },
};

function MapArt({ city }: { city?: string }) {
  // a quiet abstract street map, no external tiles
  return (
    <svg viewBox="0 0 800 420" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <rect width="800" height="420" fill="#e8eadf" />
      {[...Array(14)].map((_, i) => <rect key={i} x={(i * 97) % 760 + 10} y={(i * 53) % 360 + 10} width={70 + (i % 3) * 30} height={48 + (i % 4) * 14} rx="6" fill="#dcdfd0" />)}
      <path d="M-20 300 C 200 260, 360 330, 820 250" stroke="#fff" strokeWidth="26" fill="none" />
      <path d="M260 -20 C 300 160, 250 300, 330 460" stroke="#fff" strokeWidth="18" fill="none" />
      <path d="M520 -20 L 600 460" stroke="#fff" strokeWidth="12" fill="none" />
      <path d="M-20 120 L 820 170" stroke="#fff" strokeWidth="10" fill="none" />
      {city === "Berlin" && <path d="M-20 380 C 180 350, 420 410, 820 360" stroke="#c9dceb" strokeWidth="22" fill="none" />}
      {city === "Wien" && <circle cx="660" cy="80" r="70" fill="#d3e2c6" />}
    </svg>
  );
}

export default function GuestPage() {
  const { rsv = "" } = useParams();
  const v = useLiveVersion(`/api/guest/${rsv}/stream`);
  const { data, error, setData } = useData<any>(`/api/guest/${rsv}`, v);
  // ?chat=1 opens the help chat straight away (used by the Live view)
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get("chat") === "1");
  const [call, setCall] = useState(false);
  const toast = useToast();
  if (error) return <div className="empty"><h2 className="h2">Reservation not found</h2><Link to="/guest" className="btn btn-outline">Back</Link></div>;
  if (!data) return <div className="empty"><Spinner /></div>;
  const lang = data.guest.language || "en";
  const active = data.trackers.filter((t: any) => !t.closed);
  return (
    <div className="g-page">
      <div className="g-bar">
        <Link to="/guest"><Logo /></Link>
        <div className="row">
          <span className="label hide-sm">{data.stay.channel} · {data.stay.state.replace("_", " ")}</span>
          <span className="avatar" title={data.guest.fullName}>{initials(data.guest.fullName)}</span>
        </div>
      </div>
      <main className="g-shell">
        <div className="g-hero">
          <div>
            <span className="eyebrow">{data.stay.state === "during_stay" ? "You are staying" : "Upcoming stay"}</span>
            <h1 className="h1 mt-16">Your Trip</h1>
          </div>
          <div>
            <h2 className="h3">{data.unit.name}</h2>
            <p className="ink2 mt-4">{data.unit.headline}</p>
            <p className="small muted mt-8">{data.unit.address}</p>
          </div>
        </div>

        {active.length > 0 && (
          <div className="mt-24 col gap-12">
            {active.map((t: any) => <Tracker key={t.caseId} t={t} />)}
          </div>
        )}

        <section className="g-visual">
          <MapArt city={data.unit.city} />
          <div className="pin"><span>{data.unit.property}</span><i /></div>
          <div className="addr"><span className="label-ink">{data.unit.location}</span><p className="h3 mt-4">{data.unit.address}</p></div>
        </section>

        <dl className="g-dates">
          <div><dt className="label">Check-in</dt><dd className="h2 mt-8" style={{ margin: 0 }}>{dateLong(data.stay.arrival)}</dd><p className="small muted mt-8">From {data.stay.checkIn}</p></div>
          <div><dt className="label">Check-out</dt><dd className="h2 mt-8" style={{ margin: 0 }}>{dateLong(data.stay.departure)}</dd><p className="small muted mt-8">Until {data.stay.checkOut} · {data.stay.nights} nights</p></div>
        </dl>

        <div className="g-sections">
          <section className="g-sec">
            <div><span className="eyebrow">Access</span><h3 className="h3 mt-8">How to get in</h3><p className="small ink2 mt-4">Self check-in with your personal code.</p></div>
            <div>
              {data.access.personalCode ? (
                <div className="row between panel" style={{ marginBottom: 12 }}>
                  <div><span className="label">Your personal code</span><div className="code-big mt-8">{data.access.personalCode}</div></div>
                  <button className="icon-btn" onClick={() => { navigator.clipboard?.writeText(data.access.personalCode); toast("Code copied"); }} aria-label="Copy code"><Copy size={16} /></button>
                </div>
              ) : <p className="small muted" style={{ marginBottom: 12 }}>Your code arrives with the check-in message two days before arrival.</p>}
              {data.access.steps.map((s: any, i: number) => (
                <div className="g-step" key={i}><b>{i + 1}</b><div><div className="strong">{s.name}</div><div className="small ink2 mt-4">{s.text}</div></div></div>
              ))}
              <button className="btn btn-ghost btn-sm mt-8" onClick={() => setOpen(true)}><KeyRound size={14} />Didn't work? Get help</button>
            </div>
          </section>
          {data.unit.wifi && (
            <section className="g-sec">
              <div><span className="eyebrow">Wifi</span><h3 className="h3 mt-8">Internet</h3></div>
              <div className="panel row gap-16"><Wifi size={18} /><div><div className="mono">{data.unit.wifi.ssid}</div><div className="mono muted small">{data.unit.wifi.password}</div></div></div>
            </section>
          )}
          <section className="g-sec">
            <div><span className="eyebrow">Help</span><h3 className="h3 mt-8">Get help with your stay</h3><p className="small ink2 mt-4">Day and night. We answer in your language, by chat or by voice.</p></div>
            <div className="col gap-12">
              <button className="help-cta" onClick={() => setCall(true)} style={{ background: "var(--brand)", color: "#121212", borderColor: "var(--brand)" }}>
                <div><div className="strong">Call Arbio</div><div className="small mt-4" style={{ opacity: 0.75 }}>Just talk, in your language. Hands-free, day and night.</div></div><Phone size={18} />
              </button>
              <button className="help-cta" onClick={() => setOpen(true)}>
                <div><div className="strong">Something is wrong</div><div className="small ink2 mt-4">Heating, door, wifi, cleaning, anything. We fix it with you.</div></div><ChevronRight size={18} />
              </button>
              <button className="help-cta" onClick={() => setOpen(true)}>
                <div><div className="strong">Ask a question</div><div className="small ink2 mt-4">Luggage, parking, late check-out, extending your stay.</div></div><ChevronRight size={18} />
              </button>
            </div>
          </section>
        </div>
      </main>
      {!open && (
        <button className="btn btn-primary btn-lg" style={{ position: "fixed", right: 20, bottom: 20, zIndex: 30, boxShadow: "var(--shadow)" }} onClick={() => setOpen(true)}>
          <MessageCircle size={16} />Help{data.messages.length ? ` · ${data.messages.length}` : ""}
        </button>
      )}
      {open && <ChatSheet data={data} lang={lang} onClose={() => setOpen(false)} onView={setData} onCall={() => setCall(true)} />}
      {call && <CallOverlay data={data} lang={lang} onClose={() => setCall(false)} onView={setData} />}
    </div>
  );
}

const NUM_WORDS: Record<string, string> = { zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", null: "0", eins: "1", zwei: "2", drei: "3", vier: "4", "fünf": "5", sechs: "6", sieben: "7", acht: "8", neun: "9" };
/** "nine three four, seven five eight" → "934758" */
export function spokenDigits(t: string) {
  return t.toLowerCase().split(/[^a-z0-9äöüß]+/).map((w) => (/^\d+$/.test(w) ? w : NUM_WORDS[w] || "")).join("");
}

type CallState = "connecting" | "listening" | "thinking" | "speaking" | "ended";

/** Hands-free call with Arbio: Gradium realtime STT in, Gradium streaming TTS out, interrupt by talking. */
function CallOverlay({ data, lang, onClose, onView }: { data: any; lang: string; onClose: () => void; onView: (v: any) => void }) {
  const [state, setState] = useState<CallState>("connecting");
  const [heard, setHeard] = useState("");
  const [said, setSaid] = useState("");
  const [level, setLevel] = useState(0);
  const [secs, setSecs] = useState(0);
  const sess = useRef<VoiceSession | null>(null);
  const speaker = useRef(new StreamingSpeaker());
  const busy = useRef(false);
  const live = useRef(true);
  const toast = useToast();
  const viewRef = useRef(data);
  viewRef.current = data;

  async function say(text: string) {
    setSaid(text.replace(/\bArbio\s*$/, "").trim());
    setState("speaking");
    await speaker.current.speak(data.id, text, lang);
    if (live.current) setState("listening");
  }

  async function handleTurn(t: string) {
    if (busy.current || !t.trim()) return;
    busy.current = true;
    speaker.current.stop();
    setHeard(t);
    setState("thinking");
    try {
      const pending = viewRef.current.verification?.pending;
      const digits = spokenDigits(t);
      if (pending && digits.length >= 4 && digits.length <= 8) {
        // the guest reads the SMS code out loud
        const r = await api(`/api/guest/${data.id}/verify`, { body: { code: digits } });
        onView(r.view);
        await say(r.message || "Thank you, you are verified.");
      } else {
        const r = await api(`/api/guest/${data.id}/message`, { body: { text: t } });
        onView(r.view);
        const extra = r.verify ? ` When the SMS arrives, just read me the six digits.` : "";
        await say(r.reply + extra);
      }
    } catch (e: any) {
      const msg = e?.status === 401 ? "Sorry, that code did not match. Could you read it again?" : "Sorry, I did not catch that. Could you say it again?";
      await say(msg);
    } finally {
      busy.current = false;
    }
  }

  function listen() {
    const s = new VoiceSession(data.id, lang, {
      onPartial: (p) => {
        setHeard(p);
        // barge-in: the guest talks over the AI → stop speaking and listen
        if (speaker.current.speaking && p.trim().split(/\s+/).length >= 2) { speaker.current.stop(); setState("listening"); }
      },
      onLevel: (l) => { if (!speaker.current.speaking) setLevel(l); },
      onTurn: (t) => handleTurn(t),
      onError: (m) => toast(m),
      onState: (st) => {
        if (st === "listening" && !busy.current && !speaker.current.speaking) setState("listening");
        // the browser fallback recogniser ends after each phrase: keep the call open
        if (st === "stopped" && live.current) setTimeout(() => live.current && listen(), 300);
      },
    });
    sess.current = s;
    s.start().catch((e) => toast(e?.message || "Microphone blocked"));
  }

  useEffect(() => {
    live.current = true;
    speaker.current.onLevel = setLevel;
    const first = data.guest.firstName;
    const greeting = { de: `Hallo ${first}, hier ist Arbio. Wie kann ich helfen?`, fr: `Bonjour ${first}, ici Arbio. Comment puis-je vous aider ?`, it: `Buongiorno ${first}, sono Arbio. Come posso aiutarla?`, es: `Hola ${first}, soy Arbio. ¿En qué puedo ayudarle?` }[lang] || `Hi ${first}, this is Arbio. How can I help?`;
    say(greeting).then(() => live.current && listen());
    const timer = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => { live.current = false; clearInterval(timer); sess.current?.stop(); speaker.current.stop(); };
  }, []);

  function hangUp() {
    live.current = false;
    sess.current?.stop();
    speaker.current.stop();
    setState("ended");
    onClose();
  }

  const ring = 1 + level * 0.35;
  return (
    <div className="call" role="dialog" aria-label="Call with Arbio">
      <div className="row between" style={{ width: "100%" }}>
        <span className="label" style={{ color: "rgba(255,255,255,0.6)" }}>Arbio · voice</span>
        <span className="mono small" style={{ opacity: 0.7 }}>{String(Math.floor(secs / 60)).padStart(2, "0")}:{String(secs % 60).padStart(2, "0")}</span>
      </div>
      <div className="call-orb-wrap">
        <div className="call-orb" data-state={state} style={{ transform: `scale(${ring})` }}><span>A</span></div>
      </div>
      <div className="call-state label-ink">{{ connecting: "Connecting…", listening: "Listening", thinking: "Checking for you…", speaking: "Arbio is speaking · talk to interrupt", ended: "Call ended" }[state]}</div>
      <div className="call-captions">
        {said && <p className="call-said">{said}</p>}
        {heard && <p className="call-heard">“{heard}”</p>}
      </div>
      {data.verification?.pending && <p className="small" style={{ opacity: 0.75, textAlign: "center" }}>Read the 6-digit SMS code out loud{data.verification.demo ? <> (demo code <b className="mono">{data.verification.demoCode}</b>)</> : null}.</p>}
      <button className="call-hangup" onClick={hangUp} aria-label="Hang up"><PhoneOff size={26} /></button>
      <span className="label" style={{ color: "rgba(255,255,255,0.45)" }}>Realtime speech by Gradium</span>
    </div>
  );
}

function Tracker({ t }: { t: any }) {
  return (
    <div className="tracker fade-in">
      <div className="row between"><span className="label">Your request · {t.title}</span><span className="label">Updated {hhmm(t.updatedAt)}</span></div>
      <p className="h3 mt-8" style={{ fontWeight: 400 }}>{t.message}</p>
      <div className="tracker-steps">{t.steps.map((s: string, i: number) => <span key={i} data-on={i <= t.current} />)}</div>
      <div className="tracker-names">{t.steps.map((s: string, i: number) => <span key={i} data-on={i <= t.current}>{s}</span>)}</div>
    </div>
  );
}

function ChatSheet({ data, lang, onClose, onView, onCall }: { data: any; lang: string; onClose: () => void; onView: (v: any) => void; onCall: () => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [otp, setOtp] = useState("");
  const [otpErr, setOtpErr] = useState("");
  const [voiceOn, setVoiceOn] = useState(false);
  const [listening, setListening] = useState<"off" | "connecting" | "listening">("off");
  const [partial, setPartial] = useState("");
  const [level, setLevel] = useState(0);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [photo, setPhoto] = useState<{ mime: string; data: string; preview: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sess = useRef<VoiceSession | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const lastAi = useRef<string | null>(null);

  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [data.messages.length, sending]);
  useEffect(() => () => { sess.current?.stop(); stopSpeaking(); }, []);

  // speak new AI replies when the guest is in voice mode
  useEffect(() => {
    const ai = [...data.messages].reverse().find((m: any) => !m.incoming);
    if (!ai || ai.id === lastAi.current) return;
    const first = lastAi.current === null;
    lastAi.current = ai.id;
    if (!first && speakReplies) speak(data.id, ai.body, lang);
  }, [data.messages, speakReplies]);

  async function send(t: string, ph = photo) {
    const body = t.trim();
    if ((!body && !ph) || sending) return;
    setText(""); setPhoto(null); setSending(true);
    onView({ ...data, messages: [...data.messages, { id: "tmp", body, incoming: true, by: "you", at: new Date(data.now).toISOString(), localPhoto: ph?.preview }] });
    try {
      const r = await api(`/api/guest/${data.id}/message`, { body: { text: body, photo: ph ? { mime: ph.mime, data: ph.data } : undefined } });
      onView(r.view);
    } catch (e: any) { toast(e.message); } finally { setSending(false); }
  }

  async function pickFile(f?: File | null) {
    if (!f) return;
    try { setPhoto(await toJpeg(f)); } catch (e: any) { toast(e.message); }
  }
  async function sendSample() {
    const s = SAMPLE_PHOTO[data.id];
    if (!s) return;
    const blob = await fetch(`/demo/${s.file}.jpg`).then((r) => r.blob());
    const ph = await toJpeg(blob);
    send(s.text, ph);
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setOtpErr("");
    try {
      const r = await api(`/api/guest/${data.id}/verify`, { body: { code: otp } });
      setOtp(""); onView(r.view); toast("Verified");
    } catch (e: any) { setOtpErr(e.message); }
  }

  function toggleMic() {
    if (sess.current && !sess.current.stopped) { sess.current.stop(); sess.current = null; setListening("off"); setPartial(""); return; }
    stopSpeaking();
    setVoiceOn(true); setSpeakReplies(true);
    const s = new VoiceSession(data.id, lang, {
      onPartial: setPartial,
      onLevel: setLevel,
      onTurn: (t) => { setPartial(""); s.stop(); sess.current = null; setListening("off"); send(t); },
      onError: (m) => { toast(m); setListening("off"); },
      onState: (st) => setListening(st === "stopped" ? "off" : st),
    });
    sess.current = s;
    s.start().catch((e) => { toast(e?.message || "Microphone blocked"); setListening("off"); });
  }

  const suggestions = useMemo(() => SUGGEST[data.id] || ["The wifi does not work.", "Can I check out later?", "Where can I leave my luggage?"], [data.id]);
  const msgs = data.messages;
  const active = data.trackers.filter((t: any) => !t.closed);

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <aside className="sheet" role="dialog" aria-label="Help chat">
        <div className="sheet-head">
          <span className="avatar">A</span>
          <div className="grow">
            <div className="strong">Arbio help</div>
            <div className="label">{listening === "listening" ? "Listening…" : sending ? "Writing…" : "Replies in seconds, day and night"}</div>
          </div>
          <button className="icon-btn" onClick={() => { sess.current?.stop(); stopSpeaking(); onCall(); }} aria-label="Call Arbio" title="Call Arbio (hands-free)"><Phone size={16} /></button>
          <button className="icon-btn" onClick={() => { setSpeakReplies(!speakReplies); if (speakReplies) stopSpeaking(); }} aria-label="Read replies aloud" title="Read replies aloud">{speakReplies ? <Volume2 size={16} /> : <VolumeX size={16} />}</button>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {active[0] && (
          <div style={{ padding: "10px 16px 0" }}>
            <div className="panel" style={{ padding: 10 }}>
              <div className="row between"><span className="label">{active[0].title}</span><span className="label">{hhmm(active[0].updatedAt)}</span></div>
              <div className="small strong mt-4">{active[0].message}</div>
              <div className="tracker-steps" style={{ marginTop: 8 }}>{active[0].steps.map((s: string, i: number) => <span key={i} data-on={i <= active[0].current} style={{ background: i <= active[0].current ? "var(--ink)" : "var(--line-2)" }} />)}</div>
            </div>
          </div>
        )}
        <div className="chat">
          {msgs.length === 0 && <div className="empty" style={{ height: "auto", paddingTop: 40 }}><Sparkles size={20} /><span>Tell us what is going on. You can also tap the mic and just talk.</span></div>}
          {msgs.map((m: any) => (
            <div key={m.id} className={`msg ${m.incoming ? "msg-me" : "msg-them"}`}>
              {(m.photos || []).map((p: string) => <img key={p} className="msg-photo" src={`/api/guest/${data.id}/photo/${p}`} alt="Photo you sent" />)}
              {m.localPhoto && <img className="msg-photo" src={m.localPhoto} alt="Photo you sent" />}
              {(m.described || []).map((d: string) => <div key={d} className="tiny" style={{ opacity: 0.7, marginBottom: 4 }}>📎 {d}</div>)}
              {m.body}
              <div className="msg-meta">{m.incoming ? "You" : m.ai ? <>Arbio · AI</> : m.by === "Auto-reply" ? "Arbio · automatic" : `Arbio · ${String(m.by).split(" ")[0]}`} · {hhmm(new Date(m.at).getTime())}</div>
            </div>
          ))}
          {sending && <div className="msg msg-them typing"><i /><i /><i /></div>}
          <div ref={end} />
        </div>
        {data.verification?.pending && (
          <form className="otp-card fade-in" onSubmit={verify}>
            <div className="row gap-12"><ShieldCheck size={18} /><div className="small strong">Confirm it is you</div></div>
            <p className="small mt-4" style={{ opacity: 0.8 }}>
              {data.verification.demo ? <>Demo mode: your code is <b className="mono">{data.verification.demoCode}</b></> : <>We sent a 6-digit code by SMS to {data.verification.to} (Vonage Verify).</>}
            </p>
            <div className="row mt-8">
              <input className="input otp" style={{ fontSize: 18, padding: "8px 10px" }} value={otp} inputMode="numeric" maxLength={6} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} placeholder="••••••" />
              <button className="btn btn-primary" disabled={otp.length < 4}>Verify</button>
            </div>
            {otpErr && <p className="small mt-4" style={{ color: "#b42318" }}>{otpErr}</p>}
          </form>
        )}
        {listening !== "off" && (
          <div className="voice-banner fade-in">
            <span className="bars">{[0.4, 0.8, 1, 0.7, 0.5].map((k, i) => <i key={i} style={{ height: 4 + 12 * Math.min(1, level * k * 1.4) }} />)}</span>
            <span className="grow small">{listening === "connecting" ? "Connecting to voice…" : partial || "Listening. Speak in your language."}</span>
            <span className="label">Gradium</span>
          </div>
        )}
        {!text && !sending && !photo && (suggestions.length > 0 || SAMPLE_PHOTO[data.id]) && (
          <div className="quick">
            {SAMPLE_PHOTO[data.id] && <button onClick={sendSample}><Camera size={13} style={{ verticalAlign: -2 }} /> {SAMPLE_PHOTO[data.id].label}</button>}
            {suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s.length > 64 ? s.slice(0, 62) + "…" : s}</button>)}
          </div>
        )}
        {photo && (
          <div className="photo-pending fade-in">
            <img src={photo.preview} alt="Photo to send" />
            <span className="small grow">Photo ready. Add a few words or just send it.</span>
            <button className="icon-btn" onClick={() => setPhoto(null)} aria-label="Remove photo"><X size={16} /></button>
          </div>
        )}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <button type="button" className="mic" data-on={listening !== "off"} onClick={toggleMic} aria-label="Talk">{listening !== "off" ? <MicOff size={18} /> : <Mic size={18} />}</button>
          <button type="button" className="mic" onClick={() => fileRef.current?.click()} aria-label="Add a photo"><Camera size={18} /></button>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
          <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a message…" onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }} />
          <button className="send" disabled={(!text.trim() && !photo) || sending} aria-label="Send"><ArrowUp size={18} /></button>
        </form>
      </aside>
    </>
  );
}
