// Gemini in the live core path: understanding guest messages, writing replies in the guest's
// language, briefing the person who takes over. If no key is set or a call fails, callers fall
// back to the rule engine, so the product keeps working.
//
// Three jobs, three models, picked automatically from what your key can use:
//  - decide (Gemini Decision 1): triage of every guest message as calibrated probabilities (~0.3s)
//  - fast   (Gemini 4 Carbon, else newest flash-lite): guest replies and the live copilot (~2-5s)
//  - smart  (Gemini 4 Neon, else newest flash): the shift handover, where depth counts more than speed
const API = "https://generativelanguage.googleapis.com/v1beta";

export type Tier = "fast" | "smart";
const models: Record<Tier, string> = { smart: process.env.GEMINI_MODEL || "", fast: process.env.GEMINI_FAST_MODEL || "" };
let decisionModel = process.env.GEMINI_DECISION_MODEL || "";
let status: { enabled: boolean; model: string; fastModel: string; decisionModel: string; error?: string; calls: number; failures: number; decisions: number; lastMs?: number; lastDecisionMs?: number } = {
  enabled: false, model: "", fastModel: "", decisionModel: "", calls: 0, failures: 0, decisions: 0,
};

export const llmStatus = () => status;

const version = (n: string) => parseFloat((n.match(/gemini-(\d+(\.\d+)?)/) || [])[1] || "0");

export async function initLLM() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    status = { ...status, enabled: false, error: "GEMINI_API_KEY not set: rule-based language fallback" };
    return;
  }
  if (!models.smart || !models.fast || !decisionModel) {
    try {
      const r = await fetch(`${API}/models?pageSize=300`, { headers: { "x-goog-api-key": key } });
      const j: any = await r.json();
      const all: any[] = j.models || [];
      const has = (n: string) => all.some((m) => m.name === `models/${n}`);
      const names: string[] = all
        .filter((m: any) => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map((m: any) => String(m.name).replace("models/", ""))
        .filter((n: string) => /^gemini-\d/.test(n) && !/embedding|aqa|imagen|tts|audio|image|vision|live|robotics|learnlm|gemma|omni|native|transcribe/i.test(n));
      const stable = (n: string) => (/preview|exp/.test(n) ? -0.05 : 0);
      const flash = names.filter((n) => /flash/.test(n) && !/lite/.test(n)).sort((a, b) => version(b) + stable(b) - version(a) - stable(a));
      const lite = names.filter((n) => /flash-lite/.test(n)).sort((a, b) => version(b) + stable(b) - version(a) - stable(a));
      models.smart ||= has("gemini-4-neon") ? "gemini-4-neon" : flash[0] || "gemini-2.5-flash";
      models.fast ||= has("gemini-4-carbon") ? "gemini-4-carbon" : lite[0] || models.smart;
      decisionModel ||= all.find((m) => (m.supportedGenerationMethods || []).includes("createDecision"))?.name?.replace("models/", "") || "";
    } catch {
      models.smart ||= "gemini-2.5-flash";
      models.fast ||= "gemini-2.5-flash-lite";
    }
  }
  status = { ...status, enabled: true, model: models.smart, fastModel: models.fast, decisionModel };
  console.log(`[llm] Gemini enabled · decide ${decisionModel || "-"} · fast ${models.fast} · smart ${models.smart}`);
}

export interface DecisionAnswer { type: "noul" | "choice" | "score"; confidence: number; noul?: number; choice?: string; score?: number; probabilities?: Record<string, number> }

/**
 * Gemini Decision 1: one input, many questions, calibrated probabilities back. No text is generated,
 * so nothing can be invented. `input` is a string or content blocks (text / image).
 */
export async function decide(input: string | any[], questions: Record<string, any>, timeoutMs = 8000): Promise<Record<string, DecisionAnswer>> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !status.enabled || !decisionModel) throw new Error("decisions disabled");
  const started = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${API}/decisions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ model: decisionModel, input, questions }),
      signal: ctrl.signal,
    });
    const j: any = await r.json();
    if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    status.decisions++;
    status.lastDecisionMs = Date.now() - started;
    if (process.env.LLM_DEBUG) console.log(`[llm] decide ${decisionModel} ${status.lastDecisionMs}ms ${Object.keys(questions).length} questions`);
    return j.answers || {};
  } catch (e: any) {
    status.failures++;
    status.error = `decide: ${String(e?.message || e).slice(0, 180)}`;
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/** Yes/no question for decide(). */
export const yesNo = (instructions: string, yes = "yes", no = "no") => ({ type: "noul", instructions, criteria: { true_description: yes, false_description: no } });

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

/** Multimodal: text + one image in, text out (Gemini 4). */
export async function llmVision(system: string, user: string, image: { mime: string; data: string }, tier: Tier = "fast"): Promise<string> {
  const text = await call({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }, { inlineData: { mimeType: image.mime, data: image.data } }] }],
    generationConfig: { temperature: 0.2 },
  }, tier, 25000);
  return text.trim();
}

export async function llmText(system: string, user: string, temperature = 0.4, tier: Tier = "smart"): Promise<string> {
  const text = await call({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature },
  }, tier);
  return text.trim();
}
