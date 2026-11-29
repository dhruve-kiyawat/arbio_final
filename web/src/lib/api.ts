import { useEffect, useRef, useState, useCallback } from "react";

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: any = {}) { super(message); }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  const r = await fetch(path, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, j.error || `HTTP ${r.status}`, j);
  return j as T;
}

/** Subscribe to the server's change stream; returns a version number that bumps on every change. */
export function useLiveVersion(url: string) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: any;
    const open = () => {
      es = new EventSource(url);
      es.onmessage = (e) => {
        try { setV(JSON.parse(e.data).v); } catch { setV((x) => x + 1); }
      };
      es.onerror = () => { es?.close(); retry = setTimeout(open, 2000); };
    };
    open();
    return () => { es?.close(); clearTimeout(retry); };
  }, [url]);
  return v;
}

/** Fetch JSON and refetch whenever `dep` changes. Keeps the previous data while loading. */
export function useData<T = any>(path: string | null, dep: any = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const seq = useRef(0);
  const load = useCallback(() => {
    if (!path) return;
    const n = ++seq.current;
    api<T>(path).then((d) => { if (n === seq.current) { setData(d); setError(null); } }).catch((e) => { if (n === seq.current) setError(e); });
  }, [path]);
  useEffect(() => { load(); }, [load, dep]);
  return { data, error, reload: load, setData };
}

// ---------------------------------------------------------------- formatting (Berlin time, as the data)
const TZ = "Europe/Berlin";
export const hhmm = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(ms);
export const dayShort = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" }).format(ms).replace(",", "");
export const dayLong = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(ms);
export const ymd = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(ms);
export const dateLong = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(new Date(d + "T12:00:00"));
export const whenRel = (ms: number, now: number) => {
  const sameDay = ymd(ms) === ymd(now);
  return sameDay ? hhmm(ms) : `${dayShort(ms)} ${hhmm(ms)}`;
};
export function dueLabel(due: number | undefined, now: number) {
  if (!due) return { text: "", cls: "" };
  const m = Math.round((due - now) / 60_000);
  if (m < 0) return { text: `${fmtDur(-m)} overdue`, cls: "sla-bad" };
  if (m < 30) return { text: `in ${fmtDur(m)}`, cls: "sla-warn" };
  return { text: m < 18 * 60 ? `in ${fmtDur(m)}` : whenRel(due, now), cls: "" };
}
export function fmtDur(m: number) {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.round(h / 24)}d`;
}
export const initials = (s = "") => s.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase();
