// Voice for guests. Gradium realtime STT over a WebSocket opened straight from the browser
// with a short-lived token (the API key stays on our server), and Gradium TTS for the answer.
// If Gradium is not configured, the browser's own speech APIs are used so the demo still works.

const GRADIUM_LANGS = ["en", "fr", "es", "pt", "de"];

function toB64(buf: ArrayBuffer) {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface VoiceCallbacks {
  onPartial: (text: string) => void;
  onLevel?: (level: number) => void;
  onTurn: (text: string) => void;
  onError: (msg: string) => void;
  onState?: (s: "connecting" | "listening" | "stopped") => void;
}

export class VoiceSession {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
  private pending: Int16Array[] = [];
  private pendingLen = 0;
  private transcript = "";
  private heard = false;
  private fallback: any = null;
  stopped = false;

  constructor(private rsv: string, private lang: string, private cb: VoiceCallbacks) {}

  async start() {
    this.cb.onState?.("connecting");
    let token: string | null = null;
    try {
      const r = await fetch(`/api/guest/${this.rsv}/voice-token`);
      if (r.ok) token = (await r.json()).token;
    } catch { /* fall back */ }
    if (!token) return this.startBrowserFallback();

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const url = new URL("wss://api.gradium.ai/api/speech/asr");
    url.searchParams.set("token", token);
    this.ws = new WebSocket(url.toString());
    this.ws.onopen = () => {
      this.ws!.send(JSON.stringify({
        type: "setup", model_name: "default", input_format: "pcm",
        json_config: { language: GRADIUM_LANGS.includes(this.lang) ? this.lang : "any", keywords: { words: ["Arbio", "keypad", "key box", "Lindenhof", "Kanalblick", "Hofgarten", "FRITZ!Box"], boost: 3 } },
      }));
    };
    this.ws.onmessage = (ev) => {
      let m: any;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === "ready") { this.startMic(); this.cb.onState?.("listening"); }
      else if (m.type === "text") { this.transcript += (this.transcript ? " " : "") + m.text; this.heard = true; this.cb.onPartial(this.transcript); }
      else if (m.type === "step" || m.type === "vad") {
        const p = m.vad?.[2]?.inactivity_prob ?? 0;
        if (this.heard && p > 0.6 && this.transcript.trim().length > 2) this.finishTurn();
      } else if (m.type === "error") this.cb.onError(m.message || "Voice error");
    };
    this.ws.onerror = () => this.cb.onError("Could not reach the voice service");
    this.ws.onclose = () => { if (!this.stopped) this.stop(); };
  }

  private startMic() {
    this.ctx = new AudioContext({ sampleRate: 24000 });
    const src = this.ctx.createMediaStreamSource(this.stream!);
    this.proc = this.ctx.createScriptProcessor(4096, 1, 1);
    const ratio = this.ctx.sampleRate / 24000;
    this.proc.onaudioprocess = (e) => {
      const input = e.inputBuffer.getChannelData(0);
      let sum = 0;
      const outLen = Math.floor(input.length / ratio);
      const out = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        sum += s * s;
      }
      this.cb.onLevel?.(Math.min(1, Math.sqrt(sum / input.length) * 6));
      this.pending.push(out);
      this.pendingLen += out.length;
      while (this.pendingLen >= 1920) this.flushChunk();
    };
    src.connect(this.proc);
    this.proc.connect(this.ctx.destination);
  }

  private flushChunk() {
    const chunk = new Int16Array(1920);
    let off = 0;
    while (off < 1920 && this.pending.length) {
      const head = this.pending[0];
      const take = Math.min(head.length, 1920 - off);
      chunk.set(head.subarray(0, take), off);
      off += take;
      if (take === head.length) this.pending.shift();
      else this.pending[0] = head.subarray(take);
    }
    this.pendingLen -= 1920;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "audio", audio: toB64(chunk.buffer) }));
  }

  private finishTurn() {
    const text = this.transcript.trim();
    this.transcript = "";
    this.heard = false;
    if (text) this.cb.onTurn(text);
  }

  private startBrowserFallback() {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { this.cb.onError("Voice needs Gradium keys on the server, or a browser with speech recognition"); this.cb.onState?.("stopped"); return; }
    const rec = new SR();
    rec.lang = { de: "de-DE", fr: "fr-FR", it: "it-IT", es: "es-ES" }[this.lang] || "en-GB";
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e: any) => {
      const t = Array.from(e.results).map((r: any) => r[0].transcript).join(" ");
      this.cb.onPartial(t);
      if (e.results[e.results.length - 1].isFinal) this.cb.onTurn(t);
    };
    rec.onerror = (e: any) => this.cb.onError(e.error || "Speech error");
    rec.onend = () => { if (!this.stopped) this.stop(); };
    rec.start();
    this.fallback = rec;
    this.cb.onState?.("listening");
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    try { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "end_of_stream" })); } catch {}
    try { this.ws?.close(); } catch {}
    try { this.proc?.disconnect(); } catch {}
    try { this.ctx?.close(); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.fallback?.stop(); } catch {}
    this.cb.onState?.("stopped");
  }
}

let current: HTMLAudioElement | null = null;
export async function speak(rsv: string, text: string, lang: string) {
  const clean = text.replace(/\n+/g, " ").replace(/\bArbio\s*$/, "").trim();
  stopSpeaking();
  try {
    const r = await fetch(`/api/guest/${rsv}/tts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: clean, lang }) });
    if (!r.ok) throw new Error("tts");
    const url = URL.createObjectURL(await r.blob());
    current = new Audio(url);
    await current.play();
    return new Promise<void>((res) => { current!.onended = () => { URL.revokeObjectURL(url); res(); }; });
  } catch {
    if ("speechSynthesis" in window) {
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = { de: "de-DE", fr: "fr-FR", it: "it-IT", es: "es-ES" }[lang] || "en-GB";
      speechSynthesis.speak(u);
      return new Promise<void>((res) => { u.onend = () => res(); });
    }
  }
}
export function stopSpeaking() {
  try { current?.pause(); } catch {}
  current = null;
  try { speechSynthesis.cancel(); } catch {}
}
