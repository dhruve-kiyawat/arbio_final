// Gradium voice: the guest can talk to the agent (standing in a cold staircase with 8% battery,
// typing is the last thing you want). Speech-to-text runs as a realtime WebSocket from the
// browser with a short-lived token minted here (the API key never leaves the server).
// Text-to-speech is synthesised here and streamed back as WAV.
export const gradiumEnabled = () => !!process.env.GRADIUM_API_KEY;

export const VOICES: Record<string, string> = {
  en: "Bla6SbVMczYnOhfK", // Marlowe, en-US
  de: "MxhgvuHuUER7qjmL", // Jule, de-DE
  fr: "0fvH6XAKvA748v2v", // Tiphaine, fr-FR
  es: "EttFEG1C64bU6J3t", // Lucio, es-ES
  pt: "PFqBlOXTW2ah2iBK",
  it: "Bla6SbVMczYnOhfK",
};

export async function gradiumToken() {
  if (!gradiumEnabled()) throw new Error("GRADIUM_API_KEY not set");
  const r = await fetch("https://api.gradium.ai/api/api-keys/token", { headers: { "x-api-key": process.env.GRADIUM_API_KEY! } });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`Gradium token: ${j.detail || r.status}`);
  return { token: j.token as string, expiresAt: j.expires_at as string };
}

export async function gradiumTTS(text: string, lang = "en") {
  if (!gradiumEnabled()) throw new Error("GRADIUM_API_KEY not set");
  const r = await fetch("https://api.gradium.ai/api/speech/tts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.GRADIUM_API_KEY! },
    body: JSON.stringify({ text: text.slice(0, 1200), voice_id: VOICES[lang] || VOICES.en, output_format: "wav", only_audio: true }),
  });
  if (!r.ok) throw new Error(`Gradium TTS: ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}
