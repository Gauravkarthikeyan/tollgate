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
        error TEXT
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
        `INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        call.id, call.at, call.provider, call.endpoint, call.model, call.feature, call.user, call.status, call.latencyMs,
        call.stream ? 1 : 0, call.usage.input, call.usage.output, call.usage.cacheRead, call.usage.cacheWrite5m,
        call.usage.cacheWrite1h, call.cost, call.error,
      );
    return call;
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
  };
}
