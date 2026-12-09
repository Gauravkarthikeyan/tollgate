/**
 * What tokens cost, in US dollars per million tokens.
 *
 * Sources (check them before trusting a number; prices change):
 * - Anthropic: platform.claude.com pricing, as of 2026-11-03. Cache writes are
 *   1.25x input for the 5-minute TTL and 2x for the 1-hour TTL; cache reads are
 *   priced per model (0.1x input unless listed).
 * - OpenAI: developers.openai.com/api/docs/pricing, Standard tier, read on
 *   2026-12-02. "Long context" means more than 272K input tokens.
 *
 * Override or extend any entry with TOLLGATE_PRICES=/path/to/prices.json
 * (same shape as `Price`, keyed by model id).
 */

export type Provider = "openai" | "anthropic";

/** Where DEFAULT_PRICES come from, shown on the dashboard's Prices page. */
export const PRICE_SOURCES: Record<Provider, { url: string; asOf: string; note: string }> = {
  anthropic: {
    url: "https://platform.claude.com/docs/en/about-claude/pricing",
    asOf: "2026-11-03",
    note: "Cache writes are 1.25x input (5-minute TTL) or 2x (1-hour TTL).",
  },
  openai: {
    url: "https://developers.openai.com/api/docs/pricing",
    asOf: "2026-12-02",
    note: "Standard tier. Long-context rates apply above 272K input tokens.",
  },
};

export interface Rates {
  input: number;
  output: number;
  /** Cache reads (OpenAI: "cached input"). Missing = no caching discount published. */
  cacheRead?: number;
  /** Anthropic 5-minute cache writes. */
  cacheWrite5m?: number;
  /** Anthropic 1-hour cache writes. */
  cacheWrite1h?: number;
}

export interface Price extends Rates {
  provider: Provider;
  /** Above this many prompt tokens, `long` rates apply to the whole request. */
  longAbove?: number;
  long?: Rates;
}

/** Anthropic rates from input/output plus the model's cache-read price. */
function claude(input: number, output: number, cacheRead = input * 0.1, long?: { above: number; input: number; output: number }): Price {
  const rates = (i: number, o: number, r: number): Rates => ({ input: i, output: o, cacheRead: r, cacheWrite5m: i * 1.25, cacheWrite1h: i * 2 });
  return {
    provider: "anthropic",
    ...rates(input, output, cacheRead),
    ...(long && { longAbove: long.above, long: rates(long.input, long.output, long.input * 0.1) }),
  };
}

function gpt(input: number, cacheRead: number | undefined, output: number, long?: [number, number | undefined, number]): Price {
  return {
    provider: "openai",
    input,
    output,
    ...(cacheRead !== undefined && { cacheRead }),
    ...(long && {
      longAbove: 272_000,
      long: { input: long[0], output: long[2], ...(long[1] !== undefined && { cacheRead: long[1] }) },
    }),
  };
}

export const DEFAULT_PRICES: Record<string, Price> = {
  // Anthropic
  "claude-fable-5-2": claude(8, 40, 0.2),
  "claude-mythos-5-2": claude(8, 40, 0.2),
  "claude-fable-5-1": claude(10, 50, 0.25),
  "claude-mythos-5-1": claude(10, 50, 0.25),
  "claude-fable-5": claude(10, 50, 1),
  "claude-mythos-5": claude(10, 50, 1),
  "claude-opus-5-5": claude(4, 20, 0.2),
  "claude-opus-5": claude(5, 25),
  "claude-opus-4-8": claude(5, 25),
  "claude-opus-4-7": claude(5, 25),
  "claude-opus-4-6": claude(5, 25),
  "claude-sonnet-5-5": claude(2, 10, 0.1),
  "claude-sonnet-5": claude(2, 10),
  "claude-sonnet-4-6": claude(3, 15),
  "claude-haiku-5-5": claude(0.1, 0.5, undefined, { above: 100_000, input: 0.5, output: 2.5 }),
  "claude-haiku-4-5": claude(1, 5),

  // OpenAI, Standard tier
  "gpt-6.2-astra": gpt(8, 0.4, 40, [16, 0.8, 60]),
  "gpt-6.2-sol": gpt(2, 0.1, 10, [4, 0.2, 15]),
  "gpt-6-astra": gpt(10, 1, 50, [20, 2, 75]),
  "gpt-6.1-sol": gpt(2, 0.1, 10, [4, 0.2, 15]),
  "gpt-6.1-terra": gpt(1, 0.05, 5, [2, 0.1, 7.5]),
  "gpt-6-luna": gpt(0.1, 0.01, 0.5, [0.2, 0.02, 0.75]),
  "gpt-6-sol": gpt(2, 0.2, 10, [4, 0.4, 15]),
  "gpt-5.6-sol": gpt(5, 0.5, 30, [10, 1, 45]),
  "gpt-5.6-terra": gpt(2, 0.2, 12, [4, 0.4, 18]),
  "gpt-5.6-luna": gpt(0.2, 0.02, 1.2, [0.4, 0.04, 1.8]),
  "gpt-5.5": gpt(5, 0.5, 30, [10, 1, 45]),
  "gpt-5.5-pro": gpt(30, undefined, 180, [60, undefined, 270]),
  "gpt-5.4": gpt(2.5, 0.25, 15, [5, 0.5, 22.5]),
  "gpt-5.4-pro": gpt(30, undefined, 180, [60, undefined, 270]),
  "gpt-5.4-mini": gpt(0.75, 0.075, 4.5),
  "gpt-5.4-nano": gpt(0.2, 0.02, 1.25),
  "gpt-5.2": gpt(1.75, 0.175, 14),
  "gpt-5.2-pro": gpt(21, undefined, 168),
  "gpt-5.1": gpt(1.25, 0.125, 10),
  "gpt-5": gpt(1.25, 0.125, 10),
  "gpt-5-mini": gpt(0.25, 0.025, 2),
  "gpt-5-nano": gpt(0.05, 0.005, 0.4),
  "gpt-5-pro": gpt(15, undefined, 120),
  "gpt-4.1": gpt(2, 0.5, 8),
  "gpt-4.1-mini": gpt(0.4, 0.1, 1.6),
  "gpt-4o": gpt(2.5, 1.25, 10),
  "gpt-4o-mini": gpt(0.15, 0.075, 0.6),
  "o3-pro": gpt(20, undefined, 80),
  o3: gpt(2, 0.5, 8),
};

/** Token counts for one call, already split so no token is counted twice. */
export interface Usage {
  /** Prompt tokens billed at the normal input rate (excludes cache reads and writes). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export const EMPTY_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };

/**
 * Finds the price for a model id as the API reports it. Exact match first,
 * then the longest known id that prefixes it, so dated snapshots such as
 * "gpt-5.4-2026-03-05" resolve to "gpt-5.4" (but never "gpt-5" when
 * "gpt-5.4" exists).
 */
export function findPrice(model: string, prices: Record<string, Price> = DEFAULT_PRICES): { id: string; price: Price } | undefined {
  const m = model.toLowerCase();
  if (prices[m]) return { id: m, price: prices[m] };
  const id = Object.keys(prices)
    .filter((k) => m.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0];
  return id ? { id, price: prices[id]! } : undefined;
}

/** Cost of one call in US dollars, or null when the model isn't priced. */
export function costOf(model: string, u: Usage, prices?: Record<string, Price>): number | null {
  const found = findPrice(model, prices);
  if (!found) return null;
  const { price } = found;
  const promptTokens = u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
  const r: Rates = price.long && price.longAbove !== undefined && promptTokens > price.longAbove ? price.long : price;
  const dollars =
    u.input * r.input +
    u.output * r.output +
    u.cacheRead * (r.cacheRead ?? r.input) +
    u.cacheWrite5m * (r.cacheWrite5m ?? r.input) +
    u.cacheWrite1h * (r.cacheWrite1h ?? r.input);
  return dollars / 1_000_000;
}
