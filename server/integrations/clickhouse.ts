// ClickHouse: every case event, baton hand-over, guest message and Gemini triage is streamed into
// one ClickHouse table, and the Insights page asks ClickHouse who held the baton and for how long
// (window functions over the event log). Without CLICKHOUSE_URL this module stays off.
import crypto from "node:crypto";

const cfg = () => ({
  url: (process.env.CLICKHOUSE_URL || "").replace(/\/+$/, ""),
  user: process.env.CLICKHOUSE_USER || "default",
  password: process.env.CLICKHOUSE_PASSWORD || "",
  db: (process.env.CLICKHOUSE_DATABASE || "baton").replace(/[^A-Za-z0-9_]/g, ""),
});

export const clickhouseEnabled = () => !!process.env.CLICKHOUSE_URL;

const st = { ready: false, error: undefined as string | undefined, inserted: 0, runId: crypto.randomUUID(), lastMs: undefined as number | undefined };
export const clickhouseStatus = () => ({ ready: st.ready, error: st.error, inserted: st.inserted, runId: st.runId });

/** A new run per world reset, so replays never mix. */
export function newRun() {
  st.runId = crypto.randomUUID();
}

async function ch(sql: string, body?: string, timeoutMs = 10000): Promise<any> {
  const c = cfg();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const url = body !== undefined ? `${c.url}/?query=${encodeURIComponent(sql)}` : `${c.url}/?default_format=JSON`;
    const r = await fetch(url, {
      method: "POST",
      headers: { authorization: "Basic " + Buffer.from(`${c.user}:${c.password}`).toString("base64"), "content-type": "text/plain" },
      body: body !== undefined ? body : sql,
      signal: ctrl.signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(text.slice(0, 300));
    return text && body === undefined ? JSON.parse(text) : text;
  } finally {
    clearTimeout(t);
  }
}

export async function initClickHouse() {
  if (!clickhouseEnabled()) return;
  const { db } = cfg();
  try {
    await ch(`CREATE DATABASE IF NOT EXISTS ${db}`);
    await ch(`CREATE TABLE IF NOT EXISTS ${db}.events (
      run_id String,
      seq UInt64,
      wall_ts DateTime64(3, 'UTC'),
      sim_ts DateTime64(3, 'UTC'),
      kind LowCardinality(String),
      case_id String,
      case_type LowCardinality(String),
      team LowCardinality(String),
      person String,
      actor String,
      priority LowCardinality(String),
      reservation_id String,
      text String,
      why String,
      value Float64
    ) ENGINE = MergeTree ORDER BY (run_id, sim_ts, seq)`);
    st.ready = true;
    st.error = undefined;
    console.log(`[clickhouse] connected, table ${db}.events ready`);
  } catch (e: any) {
    st.ready = false;
    st.error = String(e?.message || e).slice(0, 200);
    console.log(`[clickhouse] not available: ${st.error}`);
  }
}

export interface EventRow {
  sim: number;
  kind: string;
  caseId?: string;
  caseType?: string;
  team?: string;
  person?: string;
  actor?: string;
  priority?: string;
  reservationId?: string;
  text?: string;
  why?: string;
  value?: number;
}

const queue: any[] = [];
let seq = 0;
const ts = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

export function track(e: EventRow) {
  if (!clickhouseEnabled()) return;
  queue.push({
    run_id: st.runId, seq: ++seq, wall_ts: ts(Date.now()), sim_ts: ts(e.sim), kind: e.kind,
    case_id: e.caseId || "", case_type: e.caseType || "", team: e.team || "", person: e.person || "",
    actor: e.actor || "", priority: e.priority || "", reservation_id: e.reservationId || "",
    text: (e.text || "").slice(0, 600), why: (e.why || "").slice(0, 300), value: Number.isFinite(e.value) ? e.value : 0,
  });
  if (queue.length > 5000) queue.splice(0, queue.length - 5000);
}

async function flush() {
  if (!st.ready || !queue.length) return;
  const rows = queue.splice(0, 2000);
  try {
    await ch(`INSERT INTO ${cfg().db}.events FORMAT JSONEachRow`, rows.map((r) => JSON.stringify(r)).join("\n"));
    st.inserted += rows.length;
  } catch (e: any) {
    st.error = String(e?.message || e).slice(0, 200);
    queue.unshift(...rows.slice(0, 2000 - queue.length));
  }
}
setInterval(() => { flush().catch(() => {}); }, 1500).unref();

/** Ownership analytics computed by ClickHouse over the event log of the current run. */
export async function chInsights(nowSim: number) {
  if (!st.ready) return null;
  await flush();
  const { db } = cfg();
  const run = st.runId.replace(/[^a-f0-9-]/g, "");
  const now = ts(nowSim);
  const started = Date.now();
  try {
    const [hold, kinds, triage, perHour] = await Promise.all([
      ch(`SELECT team, round(sum(dateDiff('millisecond', sim_ts, next_ts)) / 3600000, 1) AS hours, uniqExact(case_id) AS cases
          FROM (
            SELECT case_id, team, sim_ts,
                   leadInFrame(sim_ts, 1, toDateTime64('${now}', 3, 'UTC'))
                     OVER (PARTITION BY case_id ORDER BY sim_ts, seq ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS next_ts
            FROM ${db}.events WHERE run_id = '${run}' AND kind = 'baton'
          )
          WHERE team != 'closed' GROUP BY team ORDER BY hours DESC`),
      ch(`SELECT kind, count() AS n FROM ${db}.events WHERE run_id = '${run}' GROUP BY kind ORDER BY n DESC`),
      ch(`SELECT floor(value * 10) / 10 AS bucket, count() AS n FROM ${db}.events WHERE run_id = '${run}' AND kind = 'triage' GROUP BY bucket ORDER BY bucket`),
      ch(`SELECT toStartOfHour(sim_ts, 'Europe/Berlin') AS h, formatDateTime(h, '%a %H:00') AS hour,
                 countIf(kind = 'guest_message') AS guest, countIf(kind = 'ai_reply') AS ai, countIf(kind = 'staff_message') AS staff
          FROM ${db}.events WHERE run_id = '${run}' GROUP BY h, hour ORDER BY h`),
    ]);
    st.lastMs = Date.now() - started;
    const total = kinds.data.reduce((s: number, r: any) => s + Number(r.n), 0);
    return {
      source: "clickhouse",
      ms: st.lastMs,
      total,
      hold: hold.data.map((r: any) => ({ team: r.team, hours: Number(r.hours), cases: Number(r.cases) })),
      kinds: kinds.data.map((r: any) => ({ kind: r.kind, n: Number(r.n) })),
      triage: triage.data.map((r: any) => ({ bucket: Number(r.bucket), n: Number(r.n) })),
      perHour: perHour.data.map((r: any) => ({ hour: r.hour, guest: Number(r.guest), ai: Number(r.ai), staff: Number(r.staff) })),
    };
  } catch (e: any) {
    st.error = String(e?.message || e).slice(0, 200);
    return null;
  }
}
