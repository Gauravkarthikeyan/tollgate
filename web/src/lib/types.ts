export type Provider = "openai" | "anthropic";
export type Period = "day" | "month";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface Call {
  id: string;
  at: number;
  provider: Provider;
  endpoint: string;
  model: string | null;
  feature: string | null;
  user: string | null;
  status: number;
  latencyMs: number;
  stream: boolean;
  usage: Usage;
  cost: number | null;
  error: string | null;
  keyId: string | null;
  cacheHit: boolean;
  saved: number;
}

export interface Breakdown {
  name: string | null;
  spend: number;
  calls: number;
  saved: number;
}

export interface Summary {
  since: number;
  until: number;
  totals: {
    calls: number;
    spend: number;
    saved: number;
    errors: number;
    cacheHits: number;
    unpriced: number;
    tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
    avgLatencyMs: number;
  };
  daily: { day: number; spend: number; calls: number; saved: number }[];
  byFeature: Breakdown[];
  byUser: Breakdown[];
  byModel: Breakdown[];
  byKey: Breakdown[];
}

export interface VirtualKey {
  id: string;
  name: string;
  preview: string;
  provider: Provider;
  budgetUsd: number | null;
  budgetPeriod: Period;
  cacheTtl: number;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  spentThisPeriod: number;
  /** Spend per UTC day for the last 14 days, oldest first. */
  daily: number[];
}

export interface TagBudget {
  id: string;
  scope: "feature" | "user";
  value: string;
  amountUsd: number;
  period: Period;
  spent: number;
}

export interface BudgetAlert {
  id: string;
  at: number;
  /** "key:<id>", "feature:<name>" or "user:<name>". */
  budget: string;
  periodStart: number;
  threshold: number;
  message: string;
  delivered: boolean;
  error: string | null;
}

export interface PriceRates {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
}

export interface CatalogModel extends PriceRates {
  id: string;
  provider: Provider;
  longAbove?: number;
  long?: PriceRates;
  overridden: boolean;
  usage30d: { calls: number; spend: number };
}

export interface PriceCatalog {
  sources: Record<Provider, { url: string; asOf: string; note: string }>;
  models: CatalogModel[];
  unpriced: { model: string; calls: number }[];
}
