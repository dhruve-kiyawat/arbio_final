// Gemini in the live core path: understanding guest messages, writing replies in the guest's
// language, briefing the person who takes over. If no key is set or a call fails, callers fall
// back to the rule engine, so the product keeps working.
//
// Two tiers, picked automatically from the models your key can use:
//  - fast  (newest flash-lite): the guest path, where every second of waiting counts (~1-2s a call)
//  - smart (newest flash):      the colleague's copilot (brief, drafts, live assist), where quality counts
const API = "https://generativelanguage.googleapis.com/v1beta";

export type Tier = "fast" | "smart";
const models: Record<Tier, string> = { smart: process.env.GEMINI_MODEL || "", fast: process.env.GEMINI_FAST_MODEL || "" };
let status: { enabled: boolean; model: string; fastModel: string; error?: string; calls: number; failures: number; lastMs?: number } = {
  enabled: false, model: "", fastModel: "", calls: 0, failures: 0,
};

export const llmStatus = () => status;

const version = (n: string) => parseFloat((n.match(/gemini-(\d+(\.\d+)?)/) || [])[1] || "0");

export async function initLLM() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    status = { ...status, enabled: false, error: "GEMINI_API_KEY not set: rule-based language fallback" };
    return;
  }
  if (!models.smart || !models.fast) {
    try {
      const r = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": key } });
      const j: any = await r.json();
      const names: string[] = (j.models || [])
        .filter((m: any) => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map((m: any) => String(m.name).replace("models/", ""))
        .filter((n: string) => /^gemini-\d/.test(n) && !/embedding|aqa|imagen|tts|audio|image|vision|live|robotics|learnlm|gemma|omni|native/i.test(n));
      const stable = (n: string) => (/preview|exp/.test(n) ? -0.05 : 0);
      const flash = names.filter((n) => /flash/.test(n) && !/lite/.test(n)).sort((a, b) => version(b) + stable(b) - version(a) - stable(a));
      const lite = names.filter((n) => /flash-lite/.test(n)).sort((a, b) => version(b) + stable(b) - version(a) - stable(a));
      models.smart ||= flash[0] || "gemini-2.5-flash";
      models.fast ||= lite[0] || models.smart;
    } catch {
      models.smart ||= "gemini-2.5-flash";
      models.fast ||= "gemini-2.5-flash-lite";
    }
  }
  status = { ...status, enabled: true, model: models.smart, fastModel: models.fast };
  console.log(`[llm] Gemini enabled · fast ${models.fast} · smart ${models.smart}`);
}

// Low thinking keeps answers quick. Models that do not know the setting get it dropped once.
const thinking: Partial<Record<string, any>> = {};
const thinkingFor = (m: string) => (m in thinking ? thinking[m] : { thinkingLevel: (process.env.GEMINI_THINKING || "low").toLowerCase() });

async function call(body: any, tier: Tier, timeoutMs = 20000): Promise<string> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !status.enabled) throw new Error("llm disabled");
  const model = models[tier];
  status.calls++;
  const started = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const send = () => {
      const th = thinkingFor(model);
      return fetch(`${API}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(th ? { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: th } } : body),
        signal: ctrl.signal,
      });
    };
    let r = await send();
    let j: any = await r.json();
    if (!r.ok && thinkingFor(model) && /thinking/i.test(j?.error?.message || "")) {
      thinking[model] = null;
      r = await send();
      j = await r.json();
    }
    if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    status.lastMs = Date.now() - started;
    if (process.env.LLM_DEBUG) console.log(`[llm] ${tier} ${model} ${status.lastMs}ms in=${j.usageMetadata?.promptTokenCount} out=${j.usageMetadata?.candidatesTokenCount} think=${j.usageMetadata?.thoughtsTokenCount ?? 0}`);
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

export async function llmJSON<T = any>(system: string, user: string, schema?: any, tier: Tier = "smart"): Promise<T> {
  const text = await call({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      ...(schema ? { responseSchema: schema } : {}),
    },
  }, tier);
  return JSON.parse(text.replace(/^```json\s*|\s*```$/g, ""));
}

export async function llmText(system: string, user: string, temperature = 0.4, tier: Tier = "smart"): Promise<string> {
  const text = await call({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature },
  }, tier);
  return text.trim();
}
