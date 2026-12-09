// Fills a tollgate database with 30 days of made-up traffic, for screenshots
// and for trying the dashboard without spending money:
//
//   TOLLGATE_DB=demo.db TOLLGATE_SECRET=some-long-secret npm run demo
//
// Every number is generated, but each call is priced with the real price table
// (costOf), so the totals are what such traffic would actually cost.

import { hashKey, newVirtualKey, Vault } from "../server/src/crypto.js";
import { costOf, EMPTY_USAGE, type Usage } from "../server/src/prices.js";
import { Store } from "../server/src/store.js";

const db = process.env.TOLLGATE_DB ?? "tollgate.db";
const secret = process.env.TOLLGATE_SECRET;
if (!secret) throw new Error("Set TOLLGATE_SECRET (the same one the server uses) so the demo keys can be stored.");
const store = new Store(db);
const vault = new Vault(secret);

// A seeded random generator, so every run produces the same demo.
let seed = 42;
const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
const between = (a: number, b: number) => Math.round(a + rand() * (b - a));

const key = (name: string, provider: "openai" | "anthropic", budgetUsd: number | null, cacheTtl: number) =>
  store.addKey({
    name,
    provider,
    hash: hashKey(newVirtualKey()),
    preview: `tg_${provider === "openai" ? "oa" : "an"}…demo`,
    upstreamSealed: vault.seal(`demo-not-a-real-${provider}-key`),
    budgetUsd,
    budgetPeriod: "month",
    cacheTtl,
  });

const keys = {
  web: key("web app · production", "anthropic", 400, 0),
  jobs: key("batch jobs", "openai", 150, 3600),
  staging: key("staging", "anthropic", 20, 0),
};
store.setBudget({ scope: "feature", value: "onboarding-email", amountUsd: 40, period: "month" });
store.setBudget({ scope: "user", value: "acme-corp", amountUsd: 5, period: "day" });

interface Profile {
  feature: string;
  model: string;
  provider: "openai" | "anthropic";
  keyId: string;
  perDay: [number, number];
  input: [number, number];
  output: [number, number];
  /** Share of prompt tokens served from the provider's prompt cache. */
  cached: number;
  stream: boolean;
}

const PROFILES: Profile[] = [
  { feature: "support-bot", model: "claude-sonnet-5-5", provider: "anthropic", keyId: keys.web.id, perDay: [120, 220], input: [2500, 9000], output: [150, 700], cached: 0.7, stream: true },
  { feature: "search", model: "gpt-5.4-mini", provider: "openai", keyId: keys.jobs.id, perDay: [300, 520], input: [800, 2600], output: [40, 220], cached: 0.2, stream: false },
  { feature: "summaries", model: "claude-opus-5-5", provider: "anthropic", keyId: keys.web.id, perDay: [25, 60], input: [12_000, 40_000], output: [600, 1800], cached: 0.3, stream: true },
  { feature: "onboarding-email", model: "gpt-6.2-sol", provider: "openai", keyId: keys.jobs.id, perDay: [15, 45], input: [1500, 4000], output: [300, 900], cached: 0, stream: false },
  { feature: "triage", model: "claude-haiku-5-5", provider: "anthropic", keyId: keys.staging.id, perDay: [60, 140], input: [600, 1800], output: [20, 120], cached: 0, stream: false },
  // A fine-tune has no list price, so these calls show up as "unpriced".
  { feature: "classifier", model: "ft:gpt-5.4-mini:acme::tickets-v3", provider: "openai", keyId: keys.jobs.id, perDay: [20, 50], input: [300, 900], output: [5, 20], cached: 0, stream: false },
];
const USERS = ["acme-corp", "globex", "initech", "umbrella", "hooli", "stark-ind", "wayne-ent", null] as const;

const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY) * DAY;
let n = 0;
for (let d = 29; d >= 0; d--) {
  // Weekends are quieter; usage grows a little over the month.
  const weekday = new Date(today - d * DAY).getUTCDay();
  const load = (weekday === 0 || weekday === 6 ? 0.45 : 1) * (0.8 + (29 - d) / 100);
  for (const p of PROFILES) {
    const calls = Math.round(between(...p.perDay) * load * 0.15); // keep the demo database small
    for (let i = 0; i < calls; i++) {
      const at = today - d * DAY + between(6, 22) * 3_600_000 + between(0, 3_599_999);
      if (at > Date.now()) continue;
      const prompt = between(...p.input);
      const cacheRead = Math.round(prompt * p.cached * rand());
      const usage: Usage = { ...EMPTY_USAGE, input: prompt - cacheRead, cacheRead, output: between(...p.output) };
      const failed = rand() < 0.012;
      const cacheHit = !failed && !p.stream && p.keyId === keys.jobs.id && rand() < 0.12;
      const cost = costOf(p.model, usage);
      store.addCall({
        at,
        provider: p.provider,
        endpoint: p.provider === "anthropic" ? "/v1/messages" : "/v1/chat/completions",
        model: p.model,
        feature: p.feature,
        user: pick(USERS),
        status: failed ? pick([429, 500, 529, 400]) : 200,
        latencyMs: failed ? between(80, 400) : cacheHit ? between(3, 12) : between(400, p.stream ? 9000 : 3000),
        stream: p.stream,
        usage: failed ? EMPTY_USAGE : usage,
        cost: failed || cacheHit ? 0 : cost,
        error: failed ? "Overloaded" : null,
        keyId: p.keyId,
        cacheHit,
        saved: cacheHit ? (cost ?? 0) : 0,
      });
      n++;
    }
  }
}
store.close();
console.log(`Wrote ${n} demo calls, 3 keys and 2 tag budgets to ${db}.`);
