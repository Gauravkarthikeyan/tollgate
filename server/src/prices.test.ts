import { describe, expect, it } from "vitest";
import { costOf, EMPTY_USAGE, findPrice } from "./prices.js";

const usage = (u: Partial<typeof EMPTY_USAGE>) => ({ ...EMPTY_USAGE, ...u });
const M = 1_000_000;

describe("findPrice", () => {
  it("resolves exact ids and dated snapshots by the longest prefix", () => {
    expect(findPrice("claude-opus-5-5")?.id).toBe("claude-opus-5-5");
    expect(findPrice("gpt-5.4-2026-03-05")?.id).toBe("gpt-5.4");
    expect(findPrice("gpt-5-mini-2025-08-07")?.id).toBe("gpt-5-mini");
    expect(findPrice("GPT-4o")?.id).toBe("gpt-4o");
  });

  it("doesn't guess for unknown models", () => {
    expect(findPrice("my-finetune")).toBeUndefined();
    expect(costOf("my-finetune", usage({ input: 100 }))).toBeNull();
    // "gpt-5.4x" is not a snapshot of anything we know.
    expect(findPrice("gpt-5.4x")).toBeUndefined();
  });
});

describe("costOf", () => {
  it("prices Claude Opus 5.5 at $4 / $20 with $0.20 cache reads and 1.25x / 2x writes", () => {
    expect(costOf("claude-opus-5-5", usage({ input: M, output: M }))).toBeCloseTo(24);
    expect(costOf("claude-opus-5-5", usage({ cacheRead: M }))).toBeCloseTo(0.2);
    expect(costOf("claude-opus-5-5", usage({ cacheWrite5m: M }))).toBeCloseTo(5);
    expect(costOf("claude-opus-5-5", usage({ cacheWrite1h: M }))).toBeCloseTo(8);
  });

  it("matches the published Fable 5.2 cache-write prices ($10 and $16)", () => {
    expect(costOf("claude-fable-5-2", usage({ cacheWrite5m: M }))).toBeCloseTo(10);
    expect(costOf("claude-fable-5-2", usage({ cacheWrite1h: M }))).toBeCloseTo(16);
  });

  it("switches to long-context rates on the prompt size, including cached tokens", () => {
    // gpt-5.4: $2.50 in / $15 out, long context (>272K) $5 / $22.50.
    expect(costOf("gpt-5.4", usage({ input: 200_000, output: 1000 }))).toBeCloseTo(0.5 + 0.015);
    expect(costOf("gpt-5.4", usage({ input: 100_000, cacheRead: 200_000, output: 1000 }))).toBeCloseTo(0.5 + 0.1 + 0.0225);
    // Claude Haiku 5.5: $0.10 / $0.50 up to 100K prompt tokens, $0.50 / $2.50 above.
    expect(costOf("claude-haiku-5-5", usage({ input: 50_000 }))).toBeCloseTo(0.005);
    expect(costOf("claude-haiku-5-5", usage({ input: 150_000 }))).toBeCloseTo(0.075);
  });

  it("bills cached input at the input rate when no discount is published", () => {
    expect(costOf("gpt-5.5-pro", usage({ cacheRead: 100_000 }))).toBeCloseTo(3);
  });
});
