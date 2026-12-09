import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createAdmin, csvCell } from "./admin.js";
import { BudgetAlerts } from "./alerts.js";
import { Vault } from "./crypto.js";
import { createProxy } from "./proxy.js";
import { Store } from "./store.js";

let stores: Store[] = [];
afterEach(() => {
  stores.forEach((s) => s.close());
  stores = [];
});

function setup(token?: string) {
  const store = new Store(":memory:");
  stores.push(store);
  const vault = new Vault("test-secret-long-enough");
  let clock = Date.UTC(2026, 11, 3, 12);
  const fetchImpl = (async (input: URL | RequestInfo) => {
    void input;
    return new Response(JSON.stringify({ model: "gpt-4.1", usage: { prompt_tokens: 500_000, completion_tokens: 0 } }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const app = new Hono();
  app.route("/api", createAdmin({ store, vault, token, now: () => clock }));
  app.route("/", createProxy({ store, vault, fetchImpl, now: () => clock }));
  const auth = token ? { authorization: `Bearer ${token}` } : {};
  const api = (path: string, init: RequestInit = {}) =>
    app.request(`/api${path}`, { ...init, headers: { "content-type": "application/json", ...auth, ...(init.headers as object) } });
  const proxy = (headers: Record<string, string>) =>
    app.request("/openai/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: '{"model":"gpt-4.1"}' });
  return { app, api, proxy, store, setClock: (t: number) => (clock = t) };
}

describe("admin API", () => {
  it("creates a key, shows its secret once, and never exposes the real key", async () => {
    const { api, proxy } = setup();
    const res = await api("/keys", {
      method: "POST",
      body: JSON.stringify({ name: "web app", provider: "openai", upstreamKey: "sk-proj-SECRET", budgetUsd: 50, cacheTtl: 300 }),
    });
    expect(res.status).toBe(201);
    const { key, secret } = (await res.json()) as { key: Record<string, unknown>; secret: string };
    expect(secret).toMatch(/^tg_/);
    expect(key).toMatchObject({ name: "web app", provider: "openai", budgetUsd: 50, cacheTtl: 300, spentThisPeriod: 0 });

    const listed = JSON.stringify(await (await api("/keys")).json());
    expect(listed).not.toContain("sk-proj-SECRET");
    expect(listed).not.toContain(secret);
    expect(listed).not.toContain("hash");

    expect((await proxy({ authorization: `Bearer ${secret}` })).status).toBe(200);
    const [after] = (await (await api("/keys")).json()) as { spentThisPeriod: number }[];
    expect(after!.spentThisPeriod).toBeCloseTo(1); // 500K gpt-4.1 input tokens at $2/M
  });

  it("validates key input and revokes keys", async () => {
    const { api } = setup();
    const bad = await api("/keys", { method: "POST", body: JSON.stringify({ name: "x", provider: "openai", upstreamKey: "k", budgetUsd: -3 }) });
    expect(bad.status).toBe(400);
    expect((await api("/keys", { method: "POST", body: JSON.stringify({ name: "x", provider: "gemini", upstreamKey: "k" }) })).status).toBe(400);
    const { key } = (await (await api("/keys", { method: "POST", body: JSON.stringify({ name: "x", provider: "anthropic", upstreamKey: "k" }) })).json()) as {
      key: { id: string };
    };
    expect((await api(`/keys/${key.id}`, { method: "PATCH", body: JSON.stringify({ budgetUsd: 10, budgetPeriod: "day" }) })).status).toBe(200);
    expect((await api(`/keys/${key.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(`/keys/${key.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("summarises spend by day, feature, user and model, filling empty days", async () => {
    const { api, proxy, setClock } = setup();
    setClock(Date.UTC(2026, 11, 1, 9));
    await proxy({ "x-tollgate-feature": "search", "x-tollgate-user": "u1" });
    setClock(Date.UTC(2026, 11, 3, 9));
    await proxy({ "x-tollgate-feature": "search", "x-tollgate-user": "u2" });
    await proxy({ "x-tollgate-feature": "chat", "x-tollgate-user": "u2" });

    const s = (await (await api("/summary?days=7")).json()) as {
      totals: { calls: number; spend: number };
      daily: { day: number; spend: number }[];
      byFeature: { name: string; spend: number; calls: number }[];
      byUser: { name: string; calls: number }[];
      byModel: { name: string }[];
    };
    expect(s.totals.calls).toBe(3);
    expect(s.totals.spend).toBeCloseTo(3);
    expect(s.daily).toHaveLength(7);
    expect(s.daily.filter((d) => d.spend > 0).map((d) => new Date(d.day).getUTCDate())).toEqual([1, 3]);
    expect(s.byFeature[0]).toMatchObject({ name: "search", calls: 2 });
    expect(s.byFeature[0]!.spend).toBeCloseTo(2);
    expect(s.byUser.map((u) => u.name)).toEqual(["u2", "u1"]);
    expect(s.byModel[0]!.name).toBe("gpt-4.1");
  });

  it("filters the call log", async () => {
    const { api, proxy } = setup();
    await proxy({ "x-tollgate-feature": "a" });
    await proxy({ "x-tollgate-feature": "b" });
    await proxy({});
    expect(((await (await api("/calls?feature=a")).json()) as unknown[]).length).toBe(1);
    expect(((await (await api("/calls?feature=")).json()) as unknown[]).length).toBe(1);
    expect(((await (await api("/calls?limit=2")).json()) as unknown[]).length).toBe(2);
  });

  it("manages tag budgets and reports what they've spent", async () => {
    const { api, proxy } = setup();
    expect((await api("/budgets", { method: "POST", body: JSON.stringify({ scope: "team", value: "x", amountUsd: 1 }) })).status).toBe(400);
    const b = (await (await api("/budgets", { method: "POST", body: JSON.stringify({ scope: "feature", value: "search", amountUsd: 5, period: "day" }) })).json()) as { id: string };
    await proxy({ "x-tollgate-feature": "search" });
    const [listed] = (await (await api("/budgets")).json()) as { spent: number }[];
    expect(listed!.spent).toBeCloseTo(1);
    expect((await api(`/budgets/${b.id}`, { method: "DELETE" })).status).toBe(204);
  });

  it("exports the filtered call log as CSV", async () => {
    const { api, proxy } = setup();
    await proxy({ "x-tollgate-feature": "search", "x-tollgate-user": "u1" });
    await proxy({ "x-tollgate-feature": "chat" });
    const res = await api("/calls.csv?feature=search");
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="tollgate-calls-2026-12-03\.csv"/);
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe(
      "time_utc,provider,endpoint,model,feature,user,key_id,status,stream,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,cost_usd,cache_hit,saved_usd,latency_ms,error,call_id",
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^2026-12-03T12:00:00\.000Z,openai,\/v1\/chat\/completions,gpt-4\.1,search,u1,,200,false,500000,0,0,0,1\.00000000,false,/);
  });

  it("quotes CSV cells and defuses spreadsheet formulas from untrusted tags", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(-2)).toBe("-2"); // real numbers stay numbers
    expect(csvCell(null)).toBe("");
    expect(csvCell("plain")).toBe("plain");
  });

  it("requires the admin token when set, without affecting the proxy", async () => {
    const { app, proxy } = setup("admin-token");
    expect((await app.request("/api/summary")).status).toBe(401);
    expect((await app.request("/api/summary?token=admin-token")).status).toBe(200);
    expect((await app.request("/api/calls.csv")).status).toBe(401);
    expect((await proxy({})).status).toBe(200);
  });
});

describe("alerts API", () => {
  it("lists sent alerts and sends a test message to the configured webhook", async () => {
    const store = new Store(":memory:");
    const posted: string[] = [];
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      posted.push(JSON.parse(String(init!.body)).text);
      return new Response("ok");
    }) as typeof fetch;
    const off = new Hono().route("/api", createAdmin({ store }));
    expect(await (await off.request("/api/alerts")).json()).toEqual({ configured: false, alerts: [] });
    expect((await off.request("/api/alerts/test", { method: "POST" })).status).toBe(400);

    const alerts = new BudgetAlerts({ store, url: "https://hooks.example/x", fetchImpl });
    const on = new Hono().route("/api", createAdmin({ store, alerts }));
    store.claimAlert({ budget: "feature:summaries", periodStart: 0, threshold: 80, message: "m" });
    const listed = (await (await on.request("/api/alerts")).json()) as { configured: boolean; alerts: { budget: string }[] };
    expect(listed.configured).toBe(true);
    expect(listed.alerts.map((a) => a.budget)).toEqual(["feature:summaries"]);
    expect(await (await on.request("/api/alerts/test", { method: "POST" })).json()).toEqual({ ok: true, error: null });
    expect(posted[0]).toMatch(/^tollgate: test alert/);
  });
});

describe("trends and the price catalog", () => {
  const base = { provider: "openai" as const, endpoint: "/v1/chat/completions", feature: null, user: null, status: 200, latencyMs: 5, stream: false,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }, error: null, cacheHit: false, saved: 0 };

  it("gives each key 14 days of daily spend, today last", async () => {
    const { api, store } = setup();
    const { key } = (await (await api("/keys", { method: "POST", body: JSON.stringify({ name: "x", provider: "openai", upstreamKey: "k" }) })).json()) as { key: { id: string } };
    const today = Date.UTC(2026, 11, 3, 9);
    store.addCall({ ...base, at: today, model: "gpt-4.1", cost: 1.5, keyId: key.id });
    store.addCall({ ...base, at: today - 2 * 86_400_000, model: "gpt-4.1", cost: 0.25, keyId: key.id });
    store.addCall({ ...base, at: today - 20 * 86_400_000, model: "gpt-4.1", cost: 9, keyId: key.id }); // outside the window
    const [k] = (await (await api("/keys")).json()) as { daily: number[] }[];
    expect(k!.daily).toHaveLength(14);
    expect(k!.daily.at(-1)).toBe(1.5);
    expect(k!.daily.at(-3)).toBe(0.25);
    expect(k!.daily.reduce((a, b) => a + b, 0)).toBe(1.75);
  });

  it("lists prices with sources and usage, and flags models it can't price", async () => {
    const { api, store } = setup();
    const at = Date.UTC(2026, 11, 2);
    store.addCall({ ...base, at, model: "gpt-4.1-2025-04-14", cost: 0.5, keyId: null });
    store.addCall({ ...base, at, model: "gpt-4.1", cost: 0.25, keyId: null });
    store.addCall({ ...base, at, model: "mystery-model-9", cost: null, keyId: null });
    const cat = (await (await api("/prices/catalog")).json()) as {
      sources: Record<string, { asOf: string }>;
      models: { id: string; usage30d: { calls: number; spend: number } }[];
      unpriced: { model: string; calls: number }[];
    };
    expect(cat.sources.openai!.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(cat.models.find((m) => m.id === "gpt-4.1")!.usage30d).toEqual({ calls: 2, spend: 0.75 });
    expect(cat.unpriced).toEqual([{ model: "mystery-model-9", calls: 1 }]);
  });
});
