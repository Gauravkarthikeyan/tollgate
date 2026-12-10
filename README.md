# tollgate

**What does each of your AI features actually cost?** tollgate sits between
your app and the OpenAI and Anthropic APIs, prices every call as it happens,
and splits the bill by feature, customer and model. It can also stop spending
before it happens: budgets per key, feature or customer, enforced before a
request ever reaches the provider.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/overview-dark.png">
  <img alt="tollgate overview: $25.22 spent in 30 days, $0.42 saved by cache, 2,488 calls, 39 failed; a daily spend bar chart; spend broken down by feature (summaries 61%), by user and by model (claude-opus-5-5 61%)" src="docs/overview-light.png">
</picture>

The provider dashboards tell you what you spent. They don't tell you that the
"summaries" feature is 61% of the bill, or which customer costs you the most.
You need that the moment you put an LLM into a product with
real users, so I built a gateway that records it on every call.

You change one line, the base URL, and it works with the official SDKs as they
are. One Node process, one SQLite file, self-hosted.

## What it does

- **Prices every call** from the providers' published rates, including prompt
  cache reads and writes and long-context tiers. Streaming responses are metered
  as they pass through, without buffering a single token.
- **Splits spend** by feature and user from two optional headers,
  `x-tollgate-feature` and `x-tollgate-user`, which tollgate removes before
  forwarding.
- **Budgets with teeth.** Give a key, a feature or a customer a daily or
  monthly cap. Once it's used up, new calls get a `429` in the provider's own
  error format, and the provider is never called.
- **Alerts before the wall.** Point `TOLLGATE_ALERT_WEBHOOK` at a Slack or
  Discord incoming webhook (or anything that takes JSON) and every budget posts once
  at 80% and once when it's spent, per period. No flood on a busy day, and
  no repeat after a restart.
- **tollgate keys** (`tg_…`) stand in for your real provider keys. Your app
  never holds the real key, each key gets its own budget and cache, and
  revoking one doesn't mean rotating your OpenAI key. Provider keys are
  encrypted at rest (AES-256-GCM); tollgate keys are stored only as hashes.
- **An opt-in response cache** for identical, non-streamed requests:
  classifiers, extraction, lookups. Cache hits cost $0, and the dashboard
  shows what they saved.
- **A dashboard**: spend over time, breakdowns, a live call log, keys and
  budgets. Export any filtered view of the call log as CSV for a spreadsheet.

| Every call, as it happens | Keys with their budgets |
|---|---|
| ![The call log: time, feature and user, model, tokens in and out, cost, latency and status per call, one row expanded to show input, cache reads, cache writes and output tokens](docs/calls.png) | ![Three tollgate keys with budget meters, 14 days of daily spend as small bars, cache settings and last-used times](docs/keys.png) |

| Budgets per feature and customer | On a phone |
|---|---|
| ![Budgets for the onboarding-email feature and the acme-corp customer, each with a meter of what this period has used](docs/budgets.png) | <img alt="The overview on a phone: four stat tiles in two rows, then the spend chart" src="docs/phone.png" width="300"> |

![The Alerts section of the Budgets page: three alerts sent and delivered (acme-corp at 84% of its daily budget, the summaries feature at 90% and then over its monthly budget with new calls blocked until 1 January) and a "Test alert sent" toast](docs/alerts.png)

## How it works

```text
your app ──▶ tollgate ──────────────────────────────▶ api.openai.com / api.anthropic.com
  (SDK,        │ 1. tg_ key → real key (decrypted)
  base URL     │ 2. budget left? no → 429, provider never called
  changed)     │ 3. cache hit? → answer from cache, $0
               │ 4. forward; read `usage` from the JSON or the SSE stream as it passes
               └▶ 5. price it, log it, update the dashboard live
```

Usage comes from the provider's own response, so there are no token-counting
guesses. The details that are easy to get wrong:

- OpenAI's prompt token count *includes* cached tokens, so tollgate subtracts
  them before pricing, or they would be billed twice.
- Anthropic reports cache writes split by TTL (5 minutes or 1 hour), and the
  two are priced differently (1.25× and 2× input).
- OpenAI only reports usage on a streamed chat completion if you ask for it.
  tollgate adds `stream_options.include_usage` for you, unless you set it
  yourself (switch off with `TOLLGATE_INJECT_STREAM_USAGE=false`).
- Long prompts switch some models to a higher rate (over 272K input tokens on
  several OpenAI models, over 100K on Claude Haiku 5.5). The tier is chosen
  from the whole prompt, cached tokens included.

## Quick start

You need Node 22.13 or newer.

```sh
git clone https://github.com/Gauravkarthikeyan/tollgate
cd tollgate
npm ci
npm run build
TOLLGATE_SECRET="$(openssl rand -hex 32)" npm start      # http://localhost:8788
```

Keep that `TOLLGATE_SECRET`: it encrypts the provider keys you store, and they
can't be decrypted without it.

Then point your SDK at tollgate:

```ts
import OpenAI from "openai";

const openai = new OpenAI({
  baseURL: "http://localhost:8788/openai/v1",
  apiKey: process.env.TOLLGATE_KEY, // a tg_ key, or your provider key (passed through)
  defaultHeaders: { "x-tollgate-feature": "support-bot" },
});
```

```python
import os

import anthropic

client = anthropic.Anthropic(
    base_url="http://localhost:8788/anthropic",
    api_key=os.environ["TOLLGATE_KEY"],
    default_headers={"x-tollgate-feature": "summaries"},
)
```

Add `x-tollgate-user` per request to see spend per customer. The Setup page in
the dashboard has these snippets with your own URL filled in.

Want to look around first? `TOLLGATE_DB=demo.db TOLLGATE_SECRET=… npm run demo`
writes 30 days of made-up traffic, priced with the real price table.

### Docker

```sh
docker build -t tollgate .
docker run -p 8788:8788 -v tollgate-data:/data \
  -e TOLLGATE_SECRET=… -e TOLLGATE_ADMIN_TOKEN=… tollgate
```

CI builds this image on every push and checks that the container starts,
serves the dashboard and can store a key.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8788` | Port for the gateway, the dashboard and the admin API |
| `TOLLGATE_DB` | `tollgate.db` | SQLite file |
| `TOLLGATE_SECRET` | unset | Encrypts stored provider keys. Without it, tollgate keys are off and provider keys pass straight through |
| `TOLLGATE_ADMIN_TOKEN` | unset | Protects the dashboard and `/api`. **Set it if anyone else can reach the port.** |
| `TOLLGATE_REQUIRE_KEYS` | `false` | Reject calls that don't use a tollgate key |
| `TOLLGATE_PRICES` | unset | Path to a JSON file that overrides or adds model prices (same shape as `server/src/prices.ts`) |
| `TOLLGATE_OPENAI_BASE` / `TOLLGATE_ANTHROPIC_BASE` | the public APIs | Send traffic somewhere else, for example a regional endpoint |
| `TOLLGATE_INJECT_STREAM_USAGE` | `true` | Ask OpenAI for usage on streamed chat completions |
| `TOLLGATE_ALERT_WEBHOOK` | unset | POST budget alerts here at 80% and 100%. The body is `{"text": "tollgate: …", "tollgate": {budget, threshold, spent, limit, period, periodStart}}`, which a Slack incoming webhook posts as-is. Discord webhook URLs get `{"content": …}` instead. Mentions are disabled in both, since feature and user names come from request headers |

## Response headers

| Header | When |
|---|---|
| `x-tollgate-cost-usd` | Non-streamed calls: what this call cost |
| `x-tollgate-call-id` | Non-streamed calls: its id in the call log |
| `x-tollgate-cache` | Keys with caching on: `hit` or `miss` |

## Prices

Prices live in [`server/src/prices.ts`](server/src/prices.ts), with their
sources and the date they were read: Anthropic's pricing as of 2026-11-03, and
OpenAI's Standard tier pricing page as of 2026-12-02. Tests pin the published
numbers, so a change to the table is a deliberate one. Models that aren't in the
table, fine-tunes included, are logged as **unpriced** rather than guessed, and
the dashboard says how many there were. Add their prices with `TOLLGATE_PRICES`.

The dashboard's Prices page shows the whole table next to its sources, puts the
models you actually used in the last 30 days first, and lists every unpriced
model it has seen by name, so you know exactly what to add.

![The Prices page: the Anthropic and OpenAI sources with their dates, a warning that one fine-tuned model has no price (127 calls), and the rates for the five models used in the last 30 days, sorted by spend](docs/prices.png)

## Admin API

The dashboard runs on a small JSON API under `/api` (send
`Authorization: Bearer $TOLLGATE_ADMIN_TOKEN` when it's set):

| Method | Path | |
|---|---|---|
| `GET` | `/api/summary?days=30` | Totals, spend per day, and breakdowns by feature, user, model and key |
| `GET` | `/api/calls` | The call log; filter with `feature`, `user`, `model`, `keyId`, `errors=1`, `since`, `before`, `limit` |
| `GET` | `/api/calls.csv` | The same, as a CSV download (up to 100,000 rows; cells that a spreadsheet would treat as formulas are neutralised) |
| `GET` `POST` | `/api/keys` | List keys with this period's spend and 14 days of daily spend / create one (the secret is returned once) |
| `PATCH` `DELETE` | `/api/keys/:id` | Change name, budget or cache / revoke |
| `GET` `POST` | `/api/budgets` | List feature and user budgets with what they've spent / set one |
| `DELETE` | `/api/budgets/:id` | Remove a budget |
| `GET` | `/api/alerts` | Whether alerts are on, and the last 50 sent (with delivery status) |
| `POST` | `/api/alerts/test` | Send a test message to the alert webhook |
| `GET` | `/api/prices` | The price table in use |
| `GET` | `/api/prices/catalog` | Prices with their sources, 30-day usage per model, and unpriced models seen |
| `GET` | `/api/stream` | Server-Sent Events: one `call` event per finished call |

## Development

```sh
npm run dev        # gateway on :8788 with reload, dashboard on Vite's dev server
npm test           # 61 tests: pricing, usage parsing (streams included), the proxy, keys, budgets, alerts, cache, admin API
npm run typecheck
```

## Limitations

Things to know before you rely on it:

- **I haven't run a real, paid call through it.** I didn't have OpenAI or
  Anthropic API keys while building it, so streaming and usage parsing are
  tested against stand-in servers that copy the providers' documented formats.
  The key-swapping path did reach the real Anthropic API, with a deliberately
  fake key, which Anthropic rejected.
- **List prices only.** Batch discounts, priority or fast tiers, regional
  uplifts and negotiated rates aren't modelled, so tollgate's numbers are what
  the calls cost at list price, not necessarily your invoice.
- **Budgets stop the next call, not the current one.** A call's cost is only
  known when it finishes, so the call that crosses the line completes; the
  ones after it are refused.
- **Alert retries live in memory.** A failed alert is retried after 30 s,
  2 min and 10 min, and the dashboard shows how many attempts it took. A
  restart in that window drops the retries still pending; I chose that over a
  persistent queue to keep it one process.
- **The cache matches exact request bodies.** It's for deterministic,
  repeated requests, not conversations.
- **One process, one SQLite file.** Comfortable for a product's traffic, but
  not a horizontally scaled gateway.

## License

MIT
