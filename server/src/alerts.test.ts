import { describe, expect, it } from "vitest";
import { BudgetAlerts, alertBody } from "./alerts.js";
import { Store, type Call } from "./store.js";

// 15 Mar 2026, 12:00 UTC: mid-month, mid-day.
const NOW = Date.UTC(2026, 2, 15, 12);

function setup(failures = 0) {
  const store = new Store(":memory:");
  const posts: { text: string; tollgate: { threshold: number; budget: string } }[] = [];
  let attempts = 0;
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    if (++attempts <= failures) throw new Error("connect ECONNREFUSED");
    posts.push(JSON.parse(String(init!.body)));
    return new Response("ok");
  }) as typeof fetch;
  // Retries queue here instead of waiting; `runRetries()` fires the next one.
  const pending: { run: () => void; ms: number }[] = [];
  const schedule = (run: () => void, ms: number) => void pending.push({ run, ms });
  const runRetry = async () => {
    const next = pending.shift();
    next?.run();
    await new Promise((r) => setTimeout(r, 0));
    return next?.ms;
  };
  const alerts = new BudgetAlerts({ store, url: "https://hooks.example/alerts", fetchImpl, now: () => NOW, schedule });
  const call = (cost: number, o: Partial<Call> = {}) =>
    store.addCall({
      at: NOW, provider: "openai", endpoint: "/v1/chat/completions", model: "gpt-x", feature: "summaries", user: null,
      status: 200, latencyMs: 10, stream: false, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
      cost, error: null, keyId: null, cacheHit: false, saved: 0, ...o,
    });
  return { store, posts, alerts, call, pending, runRetry };
}

describe("budget alerts", () => {
  it("alerts once at 80% and once at 100%, never twice", async () => {
    const { store, posts, alerts, call } = setup();
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 10, period: "month" });

    expect(await alerts.afterCall(call(5))).toEqual([]);
    const at80 = await alerts.afterCall(call(3.5));
    expect(at80.map((a) => [a.threshold, a.delivered])).toEqual([[80, true]]);
    expect(await alerts.afterCall(call(0.5))).toEqual([]); // still 90%: already told
    await alerts.afterCall(call(1.5)); // 105%
    expect(await alerts.afterCall(call(1))).toEqual([]);

    expect(posts.map((p) => p.tollgate.threshold)).toEqual([80, 100]);
    expect(posts[0]!.text).toBe('tollgate: Feature "summaries" has used 85% of its monthly budget: $8.50 of $10.00.');
    expect(posts[1]!.text).toContain("New calls are blocked until 2026-04-01 00:00 UTC.");
    expect(store.listAlerts().map((a) => a.threshold)).toEqual([100, 80]);
  });

  it("sends only the 100% alert when one call jumps straight past both lines", async () => {
    const { store, posts, alerts, call } = setup();
    store.setBudget({ scope: "user", value: "mira", amountUsd: 1, period: "day" });
    await alerts.afterCall(call(2, { user: "mira", feature: null }));
    expect(posts.map((p) => [p.tollgate.budget, p.tollgate.threshold])).toEqual([["user:mira", 100]]);
    expect(posts[0]!.text).toContain("daily budget");
    expect(posts[0]!.text).toContain("2026-03-16 00:00 UTC");
  });

  it("ignores free calls and calls no budget covers", async () => {
    const { store, posts, alerts, call } = setup();
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 1, period: "month" });
    await alerts.afterCall(call(5, { feature: "search" }));
    await alerts.afterCall(call(0, { cacheHit: true }));
    expect(posts).toEqual([]);
  });

  it("records a failed delivery instead of throwing, and doesn't resend it on every call", async () => {
    const { store, alerts, call } = setup(1);
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 1, period: "month" });
    const [a] = await alerts.afterCall(call(0.9));
    expect(a).toMatchObject({ threshold: 80, delivered: false, error: "connect ECONNREFUSED" });
    expect(await alerts.afterCall(call(0.01))).toEqual([]);
    expect(store.listAlerts()[0]).toMatchObject({ delivered: false, error: "connect ECONNREFUSED" });
  });

  it("retries a failed delivery in the background until it gets through", async () => {
    const { store, posts, alerts, call, runRetry } = setup(2);
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 1, period: "month" });
    await alerts.afterCall(call(0.9));
    expect(await runRetry()).toBe(30_000);
    expect(store.listAlerts()[0]).toMatchObject({ delivered: false, error: "connect ECONNREFUSED (after 2 attempts)" });
    expect(await runRetry()).toBe(120_000);
    expect(store.listAlerts()[0]).toMatchObject({ delivered: true, error: null });
    expect(posts).toHaveLength(1);
    expect(await runRetry()).toBeUndefined(); // nothing left queued
  });

  it("gives up after the last retry and says how many attempts it made", async () => {
    const { store, alerts, call, pending, runRetry } = setup(99);
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 1, period: "month" });
    await alerts.afterCall(call(0.9));
    const delays = [];
    while (pending.length) delays.push(await runRetry());
    expect(delays).toEqual([30_000, 120_000, 600_000]);
    expect(store.listAlerts()[0]).toMatchObject({ delivered: false, error: "connect ECONNREFUSED (after 4 attempts)" });
  });

  it("doesn't let float drift turn 90% into 89%", async () => {
    const { store, posts, alerts, call } = setup();
    store.setBudget({ scope: "feature", value: "summaries", amountUsd: 1, period: "month" });
    for (let i = 0; i < 3; i++) await alerts.afterCall(call(0.3));
    expect(posts[0]!.text).toContain("used 90%");
    expect(posts[0]!.text).toContain("$0.90 of $1.00");
  });
});

describe("alert payloads", () => {
  const discord = "https://discord.com/api/webhooks/123/abc";

  it("sends Slack-style text to Slack and to any other URL", () => {
    for (const url of ["https://hooks.slack.com/services/T/B/x", "https://example.com/hook"]) {
      expect(JSON.parse(alertBody(url, "hi", { tollgate: { a: 1 } }))).toEqual({ text: "hi", tollgate: { a: 1 } });
    }
  });

  it("sends Discord content, without mentions, to Discord webhooks", () => {
    for (const url of [discord, "https://canary.discord.com/api/webhooks/1/x", "https://discordapp.com/api/webhooks/1/x"]) {
      expect(JSON.parse(alertBody(url, "hi"))).toEqual({ content: "hi", allowed_mentions: { parse: [] } });
    }
    // Only real webhook URLs: a lookalike host or another Discord path gets the default.
    expect(JSON.parse(alertBody("https://notdiscord.com/api/webhooks/1/x", "hi"))).toHaveProperty("text");
    expect(JSON.parse(alertBody("https://discord.com/channels/1", "hi"))).toHaveProperty("text");
  });

  it("can't be made to ping a whole Slack channel through a tag", () => {
    const body = JSON.parse(alertBody("https://hooks.slack.com/x", 'feature "<!channel> & co" is at 80%'));
    expect(body.text).toBe('feature "&lt;!channel&gt; &amp; co" is at 80%');
  });
});
