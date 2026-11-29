// Tavily: the copilot "looks things up" in the outside world the data pack does not cover:
// provider outages, emergency pharmacies, laundromats open on Sunday, family hotels nearby.
const cache = new Map<string, { at: number; data: any }>();

export const tavilyEnabled = () => !!process.env.TAVILY_API_KEY;

export async function tavilySearch(query: string) {
  const q = query.trim().slice(0, 300);
  if (!q) return { query: q, results: [], answer: null };
  if (!tavilyEnabled()) return { query: q, disabled: true, results: [], answer: null };
  const hit = cache.get(q);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
  const r = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
    body: JSON.stringify({ query: q, search_depth: "basic", max_results: 5, include_answer: true }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Tavily: ${j.detail?.error || j.error || r.status}`);
  const data = {
    query: q,
    answer: j.answer || null,
    results: (j.results || []).map((x: any) => ({ title: x.title, url: x.url, content: String(x.content || "").slice(0, 400) })),
  };
  cache.set(q, { at: Date.now(), data });
  return data;
}
