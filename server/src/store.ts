import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Provider, Usage } from "./prices.js";

export interface Call {
  id: string;
  at: number;
  provider: Provider;
  /** Path below the provider prefix, e.g. "/v1/chat/completions". */
  endpoint: string;
  model: string | null;
  feature: string | null;
  user: string | null;
  status: number;
  latencyMs: number;
  stream: boolean;
  usage: Usage;
  /** US dollars; null when the model has no known price. */
  cost: number | null;
  error: string | null;
  /** The tollgate key used, if any. */
  keyId: string | null;
  /** Served from tollgate's cache instead of the provider. */
  cacheHit: boolean;
  /** What a cache hit would have cost at the provider. */
  saved: number;
}

export type Period = "day" | "month";

export interface VirtualKey {
  id: string;
  name: string;
  /** First characters of the key, for recognising it in lists. */
  preview: string;
  provider: Provider;
  budgetUsd: number | null;
  budgetPeriod: Period;
  /** Seconds to cache identical non-streamed responses; 0 = off. */
  cacheTtl: number;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface TagBudget {
  id: string;
  scope: "feature" | "user";
  value: string;
  amountUsd: number;
  period: Period;
}

/** One budget alert, sent (or attempted) once per budget, period and threshold. */
export interface Alert {
  id: string;
  at: number;
  /** "key:<id>", "feature:<name>" or "user:<name>". */
  budget: string;
  periodStart: number;
  /** Percent of the budget: 80 or 100. */
  threshold: number;
  message: string;
  delivered: boolean;
  error: string | null;
}

export interface CachedResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
  cost: number;
}

export function newId(prefix = ""): string {
  return prefix + randomBytes(9).toString("base64url");
}

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS calls (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        provider TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        model TEXT,
        feature TEXT,
        user TEXT,
        status INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        stream INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,
        cache_write_5m_tokens INTEGER NOT NULL,
        cache_write_1h_tokens INTEGER NOT NULL,
        cost_usd REAL,
        error TEXT,
        key_id TEXT,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        saved_usd REAL NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS calls_by_key ON calls (key_id, at);
      CREATE TABLE IF NOT EXISTS keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        preview TEXT NOT NULL,
        provider TEXT NOT NULL,
        upstream_sealed TEXT NOT NULL,
        budget_usd REAL,
        budget_period TEXT NOT NULL DEFAULT 'month',
        cache_ttl INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('feature', 'user')),
        value TEXT NOT NULL,
        amount_usd REAL NOT NULL,
        period TEXT NOT NULL,
        UNIQUE (scope, value)
      );
      CREATE TABLE IF NOT EXISTS cache (
        hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        status INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        body BLOB NOT NULL,
        cost_usd REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        budget TEXT NOT NULL,
        period_start INTEGER NOT NULL,
        threshold INTEGER NOT NULL,
        message TEXT NOT NULL,
        delivered INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        UNIQUE (budget, period_start, threshold)
      );
      CREATE INDEX IF NOT EXISTS calls_by_time ON calls (at DESC);
      CREATE INDEX IF NOT EXISTS calls_by_feature ON calls (feature, at);
      CREATE INDEX IF NOT EXISTS calls_by_user ON calls (user, at);
    `);
  }

  addCall(c: Omit<Call, "id">): Call {
    const call = { ...c, id: newId("call_") };
    this.db
      .prepare(
        `INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        call.id, call.at, call.provider, call.endpoint, call.model, call.feature, call.user, call.status, call.latencyMs,
        call.stream ? 1 : 0, call.usage.input, call.usage.output, call.usage.cacheRead, call.usage.cacheWrite5m,
        call.usage.cacheWrite1h, call.cost, call.error, call.keyId, call.cacheHit ? 1 : 0, call.saved,
      );
    if (call.keyId) this.db.prepare("UPDATE keys SET last_used_at = ? WHERE id = ?").run(call.at, call.keyId);
    return call;
  }

  // ---- spend ------------------------------------------------------------------

  /** Dollars spent since `since` (ms), optionally for one key or one tag value. */
  spend(since: number, where: { keyId?: string; feature?: string; user?: string } = {}): number {
    const [col, val] = where.keyId ? ["key_id", where.keyId] : where.feature ? ["feature", where.feature] : where.user ? ["user", where.user] : [null, null];
    const sql = `SELECT COALESCE(SUM(cost_usd), 0) AS s FROM calls WHERE at >= ?${col ? ` AND ${col} = ?` : ""}`;
    const row = (col ? this.db.prepare(sql).get(since, val) : this.db.prepare(sql).get(since)) as { s: number };
    return Number(row.s);
  }

  // ---- alerts -------------------------------------------------------------------

  /**
   * Records an alert unless this budget already alerted at this threshold in
   * this period. Returns the new alert, or null if it was already claimed, so
   * concurrent calls and restarts can't send it twice.
   */
  claimAlert(a: Pick<Alert, "budget" | "periodStart" | "threshold" | "message">, at = Date.now()): Alert | null {
    const id = newId("alr_");
    const { changes } = this.db
      .prepare("INSERT OR IGNORE INTO alerts (id, at, budget, period_start, threshold, message) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, at, a.budget, a.periodStart, a.threshold, a.message);
    return changes > 0 ? { id, at, ...a, delivered: false, error: null } : null;
  }

  markAlert(id: string, delivered: boolean, error: string | null = null): void {
    this.db.prepare("UPDATE alerts SET delivered = ?, error = ? WHERE id = ?").run(delivered ? 1 : 0, error, id);
  }

  listAlerts(limit = 50): Alert[] {
    return (this.db.prepare("SELECT * FROM alerts ORDER BY at DESC, rowid DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      at: Number(r.at),
      budget: String(r.budget),
      periodStart: Number(r.period_start),
      threshold: Number(r.threshold),
      message: String(r.message),
      delivered: Number(r.delivered) === 1,
      error: r.error == null ? null : String(r.error),
    }));
  }

  // ---- virtual keys -------------------------------------------------------------

  addKey(k: Omit<VirtualKey, "id" | "createdAt" | "lastUsedAt" | "revokedAt"> & { hash: string; upstreamSealed: string }): VirtualKey {
    const id = newId("key_");
    const createdAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO keys (id, name, hash, preview, provider, upstream_sealed, budget_usd, budget_period, cache_ttl, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, k.name, k.hash, k.preview, k.provider, k.upstreamSealed, k.budgetUsd, k.budgetPeriod, k.cacheTtl, createdAt);
    return this.getKey(id)!;
  }

  getKey(id: string): VirtualKey | undefined {
    const row = this.db.prepare("SELECT * FROM keys WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row && toKey(row);
  }

  /** Looks a key up by its hash; includes the sealed upstream key for the proxy. */
  keyByHash(hash: string): (VirtualKey & { upstreamSealed: string }) | undefined {
    const row = this.db.prepare("SELECT * FROM keys WHERE hash = ?").get(hash) as Record<string, unknown> | undefined;
    return row && { ...toKey(row), upstreamSealed: String(row.upstream_sealed) };
  }

  listKeys(): VirtualKey[] {
    return (this.db.prepare("SELECT * FROM keys ORDER BY revoked_at IS NOT NULL, created_at DESC").all() as Record<string, unknown>[]).map(toKey);
  }

  updateKey(id: string, patch: Partial<Pick<VirtualKey, "name" | "budgetUsd" | "budgetPeriod" | "cacheTtl">>): VirtualKey | undefined {
    const cols: Record<string, string> = { name: "name", budgetUsd: "budget_usd", budgetPeriod: "budget_period", cacheTtl: "cache_ttl" };
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined && cols[k]) this.db.prepare(`UPDATE keys SET ${cols[k]} = ? WHERE id = ?`).run(v, id);
    }
    return this.getKey(id);
  }

  revokeKey(id: string): boolean {
    return this.db.prepare("UPDATE keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(Date.now(), id).changes > 0;
  }

  // ---- tag budgets ----------------------------------------------------------------

  setBudget(b: Omit<TagBudget, "id">): TagBudget {
    const id = newId("bud_");
    this.db
      .prepare(
        `INSERT INTO budgets (id, scope, value, amount_usd, period) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (scope, value) DO UPDATE SET amount_usd = excluded.amount_usd, period = excluded.period`,
      )
      .run(id, b.scope, b.value, b.amountUsd, b.period);
    return this.listBudgets().find((x) => x.scope === b.scope && x.value === b.value)!;
  }

  listBudgets(): TagBudget[] {
    return (this.db.prepare("SELECT * FROM budgets ORDER BY scope, value").all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      scope: r.scope as TagBudget["scope"],
      value: String(r.value),
      amountUsd: Number(r.amount_usd),
      period: r.period as Period,
    }));
  }

  deleteBudget(id: string): boolean {
    return this.db.prepare("DELETE FROM budgets WHERE id = ?").run(id).changes > 0;
  }

  // ---- response cache ---------------------------------------------------------------

  cacheGet(hash: string, now = Date.now()): CachedResponse | undefined {
    const row = this.db.prepare("SELECT * FROM cache WHERE hash = ? AND expires_at > ?").get(hash, now) as Record<string, unknown> | undefined;
    return (
      row && {
        status: Number(row.status),
        contentType: String(row.content_type),
        body: new Uint8Array(row.body as Uint8Array),
        cost: Number(row.cost_usd),
      }
    );
  }

  cachePut(hash: string, ttlSeconds: number, r: CachedResponse, now = Date.now()): void {
    this.db
      .prepare("INSERT OR REPLACE INTO cache (hash, expires_at, status, content_type, body, cost_usd) VALUES (?, ?, ?, ?, ?, ?)")
      .run(hash, now + ttlSeconds * 1000, r.status, r.contentType, r.body, r.cost);
    this.db.prepare("DELETE FROM cache WHERE expires_at <= ?").run(now);
  }

  recentCalls(limit = 100): Call[] {
    return (this.db.prepare("SELECT * FROM calls ORDER BY at DESC, rowid DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map(toCall);
  }

  close(): void {
    this.db.close();
  }
}

export function toCall(r: Record<string, unknown>): Call {
  return {
    id: String(r.id),
    at: Number(r.at),
    provider: r.provider as Provider,
    endpoint: String(r.endpoint),
    model: r.model == null ? null : String(r.model),
    feature: r.feature == null ? null : String(r.feature),
    user: r.user == null ? null : String(r.user),
    status: Number(r.status),
    latencyMs: Number(r.latency_ms),
    stream: r.stream === 1,
    usage: {
      input: Number(r.input_tokens),
      output: Number(r.output_tokens),
      cacheRead: Number(r.cache_read_tokens),
      cacheWrite5m: Number(r.cache_write_5m_tokens),
      cacheWrite1h: Number(r.cache_write_1h_tokens),
    },
    cost: r.cost_usd == null ? null : Number(r.cost_usd),
    error: r.error == null ? null : String(r.error),
    keyId: r.key_id == null ? null : String(r.key_id),
    cacheHit: r.cache_hit === 1,
    saved: Number(r.saved_usd ?? 0),
  };
}

function toKey(r: Record<string, unknown>): VirtualKey {
  return {
    id: String(r.id),
    name: String(r.name),
    preview: String(r.preview),
    provider: r.provider as Provider,
    budgetUsd: r.budget_usd == null ? null : Number(r.budget_usd),
    budgetPeriod: r.budget_period as Period,
    cacheTtl: Number(r.cache_ttl),
    createdAt: Number(r.created_at),
    lastUsedAt: r.last_used_at == null ? null : Number(r.last_used_at),
    revokedAt: r.revoked_at == null ? null : Number(r.revoked_at),
  };
}

/** Start of the current budget period, in UTC. */
export function periodStart(period: Period, now = Date.now()): number {
  const d = new Date(now);
  return period === "day" ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}
