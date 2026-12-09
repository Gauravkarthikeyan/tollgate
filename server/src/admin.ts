import { EventEmitter } from "node:events";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { BudgetAlerts } from "./alerts.js";
import { hashKey, newVirtualKey, type Vault } from "./crypto.js";
import { DEFAULT_PRICES, PRICE_SOURCES, findPrice, type Price, type Provider } from "./prices.js";
import { periodStart, toCall, type Call, type Period, type Store } from "./store.js";

export interface AdminOptions {
  store: Store;
  vault?: Vault;
  /** Required as `Authorization: Bearer <token>` (or ?token= for EventSource) when set. */
  token?: string;
  prices?: Record<string, Price>;
  now?: () => number;
  /** Set when TOLLGATE_ALERT_WEBHOOK is configured. */
  alerts?: BudgetAlerts;
}

const DAY = 86_400_000;
/** Days in the per-key spend trend on the Keys page. */
export const TREND_DAYS = 14;

/** Live feed of calls for the dashboard: the proxy emits, SSE clients listen. */
export const callFeed = new EventEmitter();
callFeed.setMaxListeners(0);

interface Breakdown {
  name: string | null;
  spend: number;
  calls: number;
  saved: number;
}

export function summary(store: Store, since: number, until: number) {
  const db = store.db;
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS spend, COALESCE(SUM(saved_usd), 0) AS saved,
              SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errors,
              SUM(cache_hit) AS cache_hits,
              SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced,
              COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
              COALESCE(SUM(cache_read_tokens), 0) AS cache_read,
              COALESCE(SUM(cache_write_5m_tokens + cache_write_1h_tokens), 0) AS cache_write,
              CAST(AVG(latency_ms) AS INTEGER) AS avg_latency
       FROM calls WHERE at >= ? AND at < ?`,
    )
    .get(since, until) as Record<string, number | null>;

  // One row per UTC day, including days with no calls, so charts don't skip.
  const rows = db
    .prepare(
      `SELECT (at / ${DAY}) * ${DAY} AS day, COALESCE(SUM(cost_usd), 0) AS spend, COUNT(*) AS calls, COALESCE(SUM(saved_usd), 0) AS saved
       FROM calls WHERE at >= ? AND at < ? GROUP BY day`,
    )
    .all(since, until) as { day: number; spend: number; calls: number; saved: number }[];
  const byDay = new Map(rows.map((r) => [Number(r.day), r]));
  const daily = [];
  for (let d = Math.floor(since / DAY) * DAY; d < until; d += DAY) {
    const r = byDay.get(d);
    daily.push({ day: d, spend: Number(r?.spend ?? 0), calls: Number(r?.calls ?? 0), saved: Number(r?.saved ?? 0) });
  }

  const by = (col: string, limit = 8): Breakdown[] =>
    (
      db
        .prepare(
          `SELECT ${col} AS name, COALESCE(SUM(cost_usd), 0) AS spend, COUNT(*) AS calls, COALESCE(SUM(saved_usd), 0) AS saved
           FROM calls WHERE at >= ? AND at < ? GROUP BY ${col} ORDER BY spend DESC, calls DESC LIMIT ?`,
        )
        .all(since, until, limit) as Record<string, unknown>[]
    ).map((r) => ({ name: r.name == null ? null : String(r.name), spend: Number(r.spend), calls: Number(r.calls), saved: Number(r.saved) }));

  return {
    since,
    until,
    totals: {
      calls: Number(totals.calls ?? 0),
      spend: Number(totals.spend ?? 0),
      saved: Number(totals.saved ?? 0),
      errors: Number(totals.errors ?? 0),
      cacheHits: Number(totals.cache_hits ?? 0),
      unpriced: Number(totals.unpriced ?? 0),
      tokens: {
        input: Number(totals.input ?? 0),
        output: Number(totals.output ?? 0),
        cacheRead: Number(totals.cache_read ?? 0),
        cacheWrite: Number(totals.cache_write ?? 0),
      },
      avgLatencyMs: Number(totals.avg_latency ?? 0),
    },
    daily,
    byFeature: by("feature"),
    byUser: by("user"),
    byModel: by("model"),
    byKey: by("key_id"),
  };
}

const PERIODS = new Set(["day", "month"]);
const PROVIDERS = new Set(["openai", "anthropic"]);

export function createAdmin(opts: AdminOptions) {
  const { store, vault, token } = opts;
  const now = opts.now ?? Date.now;
  const api = new Hono();

  api.use("*", async (c, next) => {
    if (!token) return next();
    const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? c.req.query("token");
    if (given !== token) return c.json({ error: "unauthorized" }, 401);
    return next();
  });

  api.get("/summary", (c) => {
    const days = Math.min(365, Math.max(1, Number(c.req.query("days") ?? 30)));
    const until = Math.floor(now() / DAY) * DAY + DAY;
    return c.json(summary(store, until - days * DAY, until));
  });

  /** The call log, filtered the same way for JSON and CSV. */
  const queryCalls = (q: Record<string, string>, maxLimit: number, defaultLimit: number): Call[] => {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const eq = (col: string, v: string | undefined) => {
      if (v === undefined) return;
      if (v === "") where.push(`${col} IS NULL`);
      else {
        where.push(`${col} = ?`);
        args.push(v);
      }
    };
    eq("feature", q.feature);
    eq("user", q.user);
    eq("model", q.model);
    eq("key_id", q.keyId);
    if (q.errors === "1") where.push("status >= 400");
    if (q.before) {
      where.push("at < ?");
      args.push(Number(q.before));
    }
    if (q.since) {
      where.push("at >= ?");
      args.push(Number(q.since));
    }
    const limit = Math.min(maxLimit, Math.max(1, Number(q.limit ?? defaultLimit)));
    const rows = store.db
      .prepare(`SELECT * FROM calls ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all(...args, limit) as Record<string, unknown>[];
    return rows.map(toCall);
  };

  api.get("/calls", (c) => c.json(queryCalls(c.req.query(), 500, 100)));

  // The same log as a spreadsheet, for finance or a one-off analysis.
  api.get("/calls.csv", (c) => {
    const calls = queryCalls(c.req.query(), 100_000, 100_000);
    const date = new Date(now()).toISOString().slice(0, 10);
    return c.body(callsToCsv(calls), 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="tollgate-calls-${date}.csv"`,
    });
  });

  // ---- keys ---------------------------------------------------------------------
  const withSpend = <T extends { id: string; budgetPeriod: Period }>(k: T, daily?: Map<string, number[]>) => ({
    ...k,
    spentThisPeriod: store.spend(periodStart(k.budgetPeriod, now()), { keyId: k.id }),
    ...(daily && { daily: daily.get(k.id) ?? new Array<number>(TREND_DAYS).fill(0) }),
  });

  /** Spend per key per UTC day for the last TREND_DAYS days (today last), in one query. */
  const dailyByKey = () => {
    const first = Math.floor(now() / DAY) * DAY - (TREND_DAYS - 1) * DAY;
    const rows = store.db
      .prepare(
        `SELECT key_id, (at / ${DAY}) * ${DAY} AS day, COALESCE(SUM(cost_usd), 0) AS spend
         FROM calls WHERE at >= ? AND key_id IS NOT NULL GROUP BY key_id, day`,
      )
      .all(first) as { key_id: string; day: number; spend: number }[];
    const out = new Map<string, number[]>();
    for (const r of rows) {
      const series = out.get(r.key_id) ?? new Array<number>(TREND_DAYS).fill(0);
      const i = (Number(r.day) - first) / DAY;
      if (i >= 0 && i < TREND_DAYS) series[i] = Number(r.spend);
      out.set(r.key_id, series);
    }
    return out;
  };

  api.get("/keys", (c) => {
    const daily = dailyByKey();
    return c.json(store.listKeys().map((k) => withSpend(k, daily)));
  });

  api.post("/keys", async (c) => {
    if (!vault) return c.json({ error: "Set TOLLGATE_SECRET to store provider keys." }, 400);
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const name = typeof b.name === "string" ? b.name.trim() : "";
    const provider = String(b.provider ?? "");
    const upstreamKey = typeof b.upstreamKey === "string" ? b.upstreamKey.trim() : "";
    const error = validateKeyFields(b) ?? (!name ? "name is required" : !PROVIDERS.has(provider) ? "provider must be openai or anthropic" : !upstreamKey ? "upstreamKey (the real provider key) is required" : null);
    if (error) return c.json({ error }, 400);
    const secret = newVirtualKey();
    const key = store.addKey({
      name,
      provider: provider as Provider,
      hash: hashKey(secret),
      preview: `${secret.slice(0, 7)}…${secret.slice(-4)}`,
      upstreamSealed: vault.seal(upstreamKey),
      budgetUsd: b.budgetUsd == null ? null : Number(b.budgetUsd),
      budgetPeriod: (b.budgetPeriod as Period) ?? "month",
      cacheTtl: Number(b.cacheTtl ?? 0),
    });
    // The only time the plaintext key is ever returned.
    return c.json({ key: withSpend(key), secret }, 201);
  });

  api.patch("/keys/:id", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const error = validateKeyFields(b);
    if (error) return c.json({ error }, 400);
    const updated = store.updateKey(c.req.param("id"), {
      name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : undefined,
      budgetUsd: "budgetUsd" in b ? (b.budgetUsd == null ? (null as unknown as number) : Number(b.budgetUsd)) : undefined,
      budgetPeriod: b.budgetPeriod as Period | undefined,
      cacheTtl: b.cacheTtl === undefined ? undefined : Number(b.cacheTtl),
    });
    return updated ? c.json(withSpend(updated)) : c.json({ error: "not found" }, 404);
  });

  api.delete("/keys/:id", (c) => (store.revokeKey(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not found or already revoked" }, 404)));

  // ---- tag budgets ------------------------------------------------------------------
  api.get("/budgets", (c) =>
    c.json(
      store.listBudgets().map((b) => ({
        ...b,
        spent: store.spend(periodStart(b.period, now()), b.scope === "feature" ? { feature: b.value } : { user: b.value }),
      })),
    ),
  );
  api.post("/budgets", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const amount = Number(b.amountUsd);
    if (b.scope !== "feature" && b.scope !== "user") return c.json({ error: "scope must be feature or user" }, 400);
    if (typeof b.value !== "string" || !b.value.trim()) return c.json({ error: "value is required" }, 400);
    if (!(amount > 0)) return c.json({ error: "amountUsd must be positive" }, 400);
    if (!PERIODS.has(String(b.period ?? "month"))) return c.json({ error: "period must be day or month" }, 400);
    return c.json(store.setBudget({ scope: b.scope, value: b.value.trim(), amountUsd: amount, period: (b.period as Period) ?? "month" }), 201);
  });
  api.delete("/budgets/:id", (c) => (store.deleteBudget(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not found" }, 404)));

  // ---- budget alerts -----------------------------------------------------------------
  api.get("/alerts", (c) => c.json({ configured: !!opts.alerts, alerts: store.listAlerts(50) }));
  api.post("/alerts/test", async (c) => {
    if (!opts.alerts) return c.json({ error: "set TOLLGATE_ALERT_WEBHOOK to turn alerts on" }, 400);
    return c.json(await opts.alerts.sendTest());
  });

  api.get("/prices", (c) => c.json(opts.prices ?? DEFAULT_PRICES));

  // Prices with where they came from and how much each model was used lately,
  // plus models seen in traffic that have no price (their calls cost "unknown").
  api.get("/prices/catalog", (c) => {
    const prices = opts.prices ?? DEFAULT_PRICES;
    const since = now() - 30 * DAY;
    const used = store.db
      .prepare(
        `SELECT model, COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS spend
         FROM calls WHERE at >= ? AND model IS NOT NULL GROUP BY model`,
      )
      .all(since) as { model: string; calls: number; spend: number }[];
    // Dated snapshots ("gpt-5.4-2026-03-05") count toward the model they're priced as.
    const usage = new Map<string, { calls: number; spend: number }>();
    const unpriced: { model: string; calls: number }[] = [];
    for (const u of used) {
      const id = findPrice(u.model, prices)?.id;
      if (!id) {
        unpriced.push({ model: u.model, calls: Number(u.calls) });
        continue;
      }
      const t = usage.get(id) ?? { calls: 0, spend: 0 };
      usage.set(id, { calls: t.calls + Number(u.calls), spend: t.spend + Number(u.spend) });
    }
    return c.json({
      sources: PRICE_SOURCES,
      models: Object.entries(prices).map(([id, p]) => ({
        id,
        ...p,
        overridden: opts.prices !== undefined && JSON.stringify(opts.prices[id]) !== JSON.stringify(DEFAULT_PRICES[id]),
        usage30d: usage.get(id) ?? { calls: 0, spend: 0 },
      })),
      unpriced,
    });
  });

  api.get("/stream", (c) =>
    streamSSE(c, async (stream) => {
      const onCall = (call: Call) => void stream.writeSSE({ event: "call", data: JSON.stringify(call), id: call.id });
      callFeed.on("call", onCall);
      stream.onAbort(() => {
        callFeed.off("call", onCall);
      });
      await stream.writeSSE({ event: "ready", data: "{}" });
      while (!stream.aborted) {
        await stream.sleep(15_000);
        if (!stream.aborted) await stream.writeSSE({ event: "ping", data: "{}" });
      }
    }),
  );

  return api;
}

const CSV_COLUMNS = [
  "time_utc", "provider", "endpoint", "model", "feature", "user", "key_id", "status", "stream",
  "input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens",
  "cost_usd", "cache_hit", "saved_usd", "latency_ms", "error", "call_id",
] as const;

/**
 * One CSV cell. Quotes when needed, and neutralises values that a spreadsheet
 * would run as a formula (=, +, -, @): feature and user names come from
 * request headers, so they're untrusted.
 */
export function csvCell(v: string | number | boolean | null): string {
  if (v === null) return "";
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function callsToCsv(calls: Call[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const c of calls) {
    lines.push(
      [
        new Date(c.at).toISOString(),
        c.provider,
        c.endpoint,
        c.model,
        c.feature,
        c.user,
        c.keyId,
        c.status,
        c.stream,
        c.usage.input,
        c.usage.cacheRead,
        c.usage.cacheWrite5m + c.usage.cacheWrite1h,
        c.usage.output,
        c.cost === null ? null : c.cost.toFixed(8),
        c.cacheHit,
        c.saved.toFixed(8),
        c.latencyMs,
        c.error,
        c.id,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

function validateKeyFields(b: Record<string, unknown>): string | null {
  if (b.budgetUsd != null && !(Number(b.budgetUsd) > 0)) return "budgetUsd must be a positive number (or null for no budget)";
  if (b.budgetPeriod !== undefined && !PERIODS.has(String(b.budgetPeriod))) return "budgetPeriod must be day or month";
  if (b.cacheTtl !== undefined && !(Number.isInteger(Number(b.cacheTtl)) && Number(b.cacheTtl) >= 0 && Number(b.cacheTtl) <= 30 * 86_400)) {
    return "cacheTtl must be 0–2592000 seconds";
  }
  return null;
}
