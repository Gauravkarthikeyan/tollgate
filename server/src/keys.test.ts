import { afterEach, describe, expect, it } from "vitest";
import { hashKey, newVirtualKey, Vault } from "./crypto.js";
import { createProxy, type ProxyOptions } from "./proxy.js";
import { Store, type Period } from "./store.js";

const vault = new Vault("test-secret-long-enough");
let stores: Store[] = [];
afterEach(() => {
  stores.forEach((s) => s.close());
  stores = [];
});

/** Every upstream call costs 1.25M gpt-4.1 input tokens = $2.50 (gpt-4.1 has no long-context tier), so budgets are easy to reason about. */
function setup(extra: Partial<ProxyOptions> = {}) {
  const store = new Store(":memory:");
  stores.push(store);
  const seen: Request[] = [];
  let clock = Date.UTC(2026, 11, 3, 10);
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    seen.push(new Request(input, init));
    const isAnthropic = String(input).includes("anthropic");
    const body = isAnthropic
      ? { model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 100 } }
      : { model: "gpt-4.1", usage: { prompt_tokens: 1_250_000, completion_tokens: 0 } };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const app = createProxy({ store, fetchImpl, vault, now: () => clock, ...extra });
  const key = (o: { provider?: "openai" | "anthropic"; budgetUsd?: number | null; period?: Period; cacheTtl?: number } = {}) => {
    const plaintext = newVirtualKey();
    const k = store.addKey({
      name: "backend",
      hash: hashKey(plaintext),
      preview: plaintext.slice(0, 10),
      provider: o.provider ?? "openai",
      upstreamSealed: vault.seal(o.provider === "anthropic" ? "sk-ant-REAL" : "sk-proj-REAL"),
      budgetUsd: o.budgetUsd ?? null,
      budgetPeriod: o.period ?? "month",
      cacheTtl: o.cacheTtl ?? 0,
    });
    return { plaintext, id: k.id };
  };
  const call = (k: string | null, body: object = { model: "gpt-5.4", messages: [{ role: "user", content: "hi" }] }, headers: Record<string, string> = {}) =>
    app.request("/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", ...(k ? { authorization: `Bearer ${k}` } : {}), ...headers },
      body: JSON.stringify(body),
    });
  return { app, store, seen, key, call, advance: (ms: number) => (clock += ms) };
}

describe("tollgate keys", () => {
  it("swap the tollgate key for the real provider key, and attribute the call", async () => {
    const { seen, key, call, store } = setup();
    const k = key();
    expect((await call(k.plaintext)).status).toBe(200);
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer sk-proj-REAL");
    expect(store.recentCalls()[0]!.keyId).toBe(k.id);
    expect(store.getKey(k.id)!.lastUsedAt).not.toBeNull();
  });

  it("put Anthropic keys in x-api-key", async () => {
    const { app, seen, key } = setup();
    const k = key({ provider: "anthropic" });
    await app.request("/anthropic/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": k.plaintext }, body: "{}" });
    expect(seen[0]!.headers.get("x-api-key")).toBe("sk-ant-REAL");
    expect(seen[0]!.headers.get("authorization")).toBeNull();
  });

  it("reject unknown, revoked and wrong-provider keys in the provider's error format", async () => {
    const { app, store, seen, key, call } = setup();
    const bad = await call("tg_not-a-real-key");
    expect(bad.status).toBe(401);
    expect(((await bad.json()) as { error: { type: string } }).error.type).toBe("tollgate_invalid_key");

    const k = key();
    store.revokeKey(k.id);
    expect((await call(k.plaintext)).status).toBe(401);

    const anth = key({ provider: "anthropic" });
    expect((await call(anth.plaintext)).status).toBe(400);
    const r = await app.request("/anthropic/v1/messages", { method: "POST", headers: { "x-api-key": "tg_nope" }, body: "{}" });
    expect(await r.json()).toMatchObject({ type: "error", error: { type: "tollgate_invalid_key" } });
    expect(seen).toHaveLength(0);
  });

  it("can require tollgate keys instead of passing provider keys through", async () => {
    const { call } = setup({ requireKeys: true });
    expect((await call("sk-proj-direct")).status).toBe(401);
  });
});

describe("budgets", () => {
  it("stop a key once its budget is spent, before calling the provider", async () => {
    const { seen, key, call } = setup();
    const k = key({ budgetUsd: 5 });
    expect((await call(k.plaintext)).status).toBe(200); // $2.50
    expect((await call(k.plaintext)).status).toBe(200); // $5.00, crosses the line
    const blocked = await call(k.plaintext);
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as { error: { message: string } }).error.message).toBe('Key "backend" has used $5.00 of its $5.00 monthly budget.');
    expect(seen).toHaveLength(2);
  });

  it("reset when the period does", async () => {
    const { key, call, advance } = setup();
    const k = key({ budgetUsd: 2, period: "day" });
    await call(k.plaintext);
    expect((await call(k.plaintext)).status).toBe(429);
    advance(24 * 3600 * 1000);
    expect((await call(k.plaintext)).status).toBe(200);
  });

  it("apply to feature and user tags too, whichever key is used", async () => {
    const { store, call } = setup();
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 2, period: "month" });
    const tag = { "x-tollgate-feature": "summaries" };
    expect((await call(null, undefined, tag)).status).toBe(200);
    expect((await call(null, undefined, tag)).status).toBe(429);
    expect((await call(null)).status).toBe(200); // untagged traffic isn't affected
    expect(store.recentCalls()[1]).toMatchObject({ status: 429, cost: 0, error: 'Feature "summaries" has used $2.50 of its $2.00 monthly budget.' });
  });
});

describe("cache", () => {
  it("serves identical requests from cache, for free, and counts the saving", async () => {
    const { seen, key, call, store } = setup();
    const k = key({ cacheTtl: 600 });
    const first = await call(k.plaintext);
    expect(first.headers.get("x-tollgate-cache")).toBe("miss");
    const second = await call(k.plaintext);
    expect(second.headers.get("x-tollgate-cache")).toBe("hit");
    expect(await second.json()).toMatchObject({ model: "gpt-4.1" });
    expect(seen).toHaveLength(1);
    const [hit] = store.recentCalls();
    expect(hit).toMatchObject({ cacheHit: true, cost: 0 });
    expect(hit!.saved).toBeCloseTo(2.5);
  });

  it("misses on a different body, on streams, after the TTL, and when the key has no cache", async () => {
    const { seen, key, call, advance } = setup();
    const k = key({ cacheTtl: 60 });
    await call(k.plaintext);
    await call(k.plaintext, { model: "gpt-5.4", messages: [{ role: "user", content: "different" }] });
    await call(k.plaintext, { model: "gpt-5.4", stream: true });
    advance(61_000);
    await call(k.plaintext);
    const plain = key();
    await call(plain.plaintext);
    await call(plain.plaintext);
    expect(seen).toHaveLength(6);
  });
});
