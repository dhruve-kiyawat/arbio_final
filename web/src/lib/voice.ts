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
    let src: MediaStreamAudioSourceNode;
    try {
      this.ctx = new AudioContext({ sampleRate: 24000 });
      src = this.ctx.createMediaStreamSource(this.stream!);
    } catch {
      // some browsers (Firefox) only record at the device rate: record there and downsample
      try { this.ctx?.close(); } catch {}
      this.ctx = new AudioContext();
      src = this.ctx.createMediaStreamSource(this.stream!);
    }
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

/**
 * Streaming speech for calls: Gradium TTS over a WebSocket, 48 kHz PCM chunks scheduled gaplessly
 * as they arrive, so the guest hears the first words while the rest is still being synthesised.
 * stop() cuts it off at once (barge-in).
 */
export class StreamingSpeaker {
  private ctx: AudioContext | null = null;
  private ws: WebSocket | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private nextTime = 0;
  speaking = false;
  onLevel?: (l: number) => void;

  async speak(rsv: string, text: string, lang: string): Promise<"done" | "stopped" | "fallback"> {
    this.stop();
    const clean = text.replace(/\n+/g, " ").replace(/\bArbio\s*$/, "").trim();
    let tok: any = null;
    try {
      const r = await fetch(`/api/guest/${rsv}/voice-token?lang=${encodeURIComponent(lang)}`);
      if (r.ok) tok = await r.json();
    } catch { /* fall back */ }
    if (!tok?.token) { await speak(rsv, clean, lang); return "fallback"; }
    this.ctx = this.ctx || new AudioContext({ sampleRate: 48000 });
    if (this.ctx.state === "suspended") await this.ctx.resume();
    this.nextTime = this.ctx.currentTime + 0.05;
    this.speaking = true;
    return new Promise((resolve) => {
      const url = new URL("wss://api.gradium.ai/api/speech/tts");
      url.searchParams.set("token", tok.token);
      const ws = new WebSocket(url.toString());
      this.ws = ws;
      let ended = false;
      const finish = (how: "done" | "stopped") => {
        if (!this.speaking && how === "done") return;
        const wait = Math.max(0, (this.nextTime - (this.ctx?.currentTime || 0)) * 1000);
        setTimeout(() => { if (this.ws === ws || how === "stopped") { this.speaking = false; resolve(how); } }, how === "done" ? wait : 0);
      };
      ws.onopen = () => ws.send(JSON.stringify({ type: "setup", voice_id: tok.voiceId, model_name: "default", output_format: "pcm" }));
      ws.onmessage = (ev) => {
        let m: any;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type === "ready") {
          // send word-aligned pieces so the server can start speaking early
          for (const part of clean.match(/[^.!?]+[.!?]*\s*/g) || [clean]) ws.send(JSON.stringify({ type: "text", text: part.trim() }));
          ws.send(JSON.stringify({ type: "end_of_stream" }));
        } else if (m.type === "audio" && this.ctx && this.speaking) {
          const bin = atob(m.audio);
          const pcm = new Int16Array(bin.length / 2);
          for (let i = 0; i < pcm.length; i++) pcm[i] = (bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)) << 16 >> 16;
          const buf = this.ctx.createBuffer(1, pcm.length, 48000);
          const ch = buf.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < pcm.length; i++) { ch[i] = pcm[i] / 32768; sum += ch[i] * ch[i]; }
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.connect(this.ctx.destination);
          const at = Math.max(this.nextTime, this.ctx.currentTime + 0.02);
          src.start(at);
          this.nextTime = at + buf.duration;
          this.sources.push(src);
          const level = Math.min(1, Math.sqrt(sum / pcm.length) * 5);
          setTimeout(() => this.onLevel?.(level), Math.max(0, (at - this.ctx.currentTime) * 1000));
          src.onended = () => { this.sources = this.sources.filter((s) => s !== src); if (ended && !this.sources.length) finish("done"); };
        } else if (m.type === "end_of_stream") {
          ended = true;
          if (!this.sources.length) finish("done");
        } else if (m.type === "error") {
          ended = true;
          finish("done");
        }
      };
      ws.onerror = () => { ended = true; finish("done"); };
      (this as any)._resolveStop = () => resolve("stopped");
    });
  }

  stop() {
    const wasSpeaking = this.speaking;
    this.speaking = false;
    try { this.ws?.close(); } catch {}
    this.ws = null;
    for (const s of this.sources) { try { s.stop(); } catch {} }
    this.sources = [];
    this.onLevel?.(0);
    if (wasSpeaking) (this as any)._resolveStop?.();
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
