// Gemini in the live core path: understanding guest messages, writing replies in the guest's
// language, briefing the person who takes over. If no key is set or a call fails, callers fall
// back to the rule engine, so the product keeps working.
const API = "https://generativelanguage.googleapis.com/v1beta";

let model = process.env.GEMINI_MODEL || "";
let status: { enabled: boolean; model: string; error?: string; calls: number; failures: number } = {
  enabled: false, model: "", calls: 0, failures: 0,
};

export const llmStatus = () => status;

export async function initLLM() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    status = { ...status, enabled: false, error: "GEMINI_API_KEY not set: rule-based language fallback" };
    return;
  }
  if (!model) {
    try {
      const r = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": key } });
      const j: any = await r.json();
      const names: string[] = (j.models || [])
        .filter((m: any) => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map((m: any) => String(m.name).replace("models/", ""))
        .filter((n: string) => !/embedding|aqa|imagen|tts|audio|image|vision|live|robotics|learnlm|gemma/i.test(n));
      const score = (n: string) => {
        const v = parseFloat((n.match(/gemini-(\d+(\.\d+)?)/) || [])[1] || "0");
        return v * 10 + (/flash/.test(n) ? 3 : 0) + (/lite/.test(n) ? -2 : 0) + (/preview|exp/.test(n) ? -1 : 0);
      };
      names.sort((a, b) => score(b) - score(a));
      model = names[0] || "gemini-2.5-flash";
    } catch (e: any) {
      model = "gemini-2.5-flash";
    }
  }
  status = { ...status, enabled: true, model };
  console.log(`[llm] Gemini enabled, model ${model}`);
}

async function call(body: any, timeoutMs = 20000): Promise<string> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !status.enabled) throw new Error("llm disabled");
  status.calls++;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${API}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const j: any = await r.json();
    if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    const text = (j.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
    if (!text) throw new Error("empty response");
    status.error = undefined;
    return text;
  } catch (e: any) {
    status.failures++;
    status.error = String(e?.message || e).slice(0, 200);
    throw e;
  } finally {
    clearTimeout(t);
  }
}

export async function llmJSON<T = any>(system: string, user: string, schema?: any): Promise<T> {
  const text = await call({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      ...(schema ? { responseSchema: schema } : {}),
    },
  });
  return JSON.parse(text.replace(/^```json\s*|\s*```$/g, ""));
}

export async function llmText(system: string, user: string, temperature = 0.4): Promise<string> {
  const text = await call({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature },
  });
  return text.trim();
}
