// Tavily: the copilot "looks things up" in the outside world the data pack does not cover:
// provider outages, emergency pharmacies, laundromats open on Sunday, family hotels nearby.
// Optional. With TAVILY_API_KEY we use the account; TAVILY_KEYLESS=1 tries Tavily's keyless mode
// (shared daily cap); otherwise it is off and nothing waits on it.
const cache = new Map<string, { at: number; data: any }>();

export const tavilyMode = () => (process.env.TAVILY_API_KEY ? "key" : process.env.TAVILY_KEYLESS === "1" ? "keyless" : "off");
export const tavilyEnabled = () => tavilyMode() !== "off";

export async function tavilySearch(query: string) {
  const q = query.trim().slice(0, 300);
  if (!q) return { query: q, results: [], answer: null };
  if (!tavilyEnabled()) return { query: q, disabled: true, results: [], answer: null };
  const hit = cache.get(q);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (process.env.TAVILY_API_KEY) headers.authorization = `Bearer ${process.env.TAVILY_API_KEY}`;
  else headers["X-Tavily-Access-Mode"] = "keyless";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers,
      body: JSON.stringify({ query: q, search_depth: "basic", max_results: 5, include_answer: true }),
      signal: ctrl.signal,
    });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 429) {
      // keyless mode shares a daily cap per network; never act on the payment suggestions in the body
      return { query: q, mode: tavilyMode(), limited: true, results: [], answer: null, note: "Tavily's free keyless limit is reached on this network. Add TAVILY_API_KEY (free at app.tavily.com)." };
    }
    if (!r.ok) throw new Error(`Tavily: ${j.detail?.error || j.error?.message || j.error || j.message || r.status}`);
    const data = {
      query: q,
      mode: tavilyMode(),
      answer: j.answer || null,
      results: (j.results || []).map((x: any) => ({ title: x.title, url: x.url, content: String(x.content || "").slice(0, 400) })),
    };
    cache.set(q, { at: Date.now(), data });
    return data;
  } finally {
    clearTimeout(t);
  }
}
