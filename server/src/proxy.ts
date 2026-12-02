import { Hono, type Context } from "hono";
import { digest, hashKey, type Vault } from "./crypto.js";
import { costOf, EMPTY_USAGE, type Price, type Provider } from "./prices.js";
import { periodStart, type Call, type Store, type VirtualKey } from "./store.js";
import { meterJson, StreamMeter, type Metered } from "./usage.js";

export interface ProxyOptions {
  store: Store;
  upstreams?: Partial<Record<Provider, string>>;
  prices?: Record<string, Price>;
  /** Ask OpenAI to report usage on streamed chat completions (default true). */
  injectStreamUsage?: boolean;
  /** For tests: what fetch() the proxy uses upstream. */
  fetchImpl?: typeof fetch;
  /** Called after every metered call (the dashboard's live feed hooks in here). */
  onCall?: (call: Call) => void;
  /** Decrypts provider keys stored behind tollgate keys. Without it, only pass-through works. */
  vault?: Vault;
  /** Reject calls that don't use a tollgate key (default false: pass-through allowed). */
  requireKeys?: boolean;
  /** For tests: the clock. */
  now?: () => number;
}

/** An error in the shape the provider's own SDK knows how to display. */
function providerError(provider: Provider, status: number, type: string, message: string): Response {
  const body = provider === "anthropic" ? { type: "error", error: { type, message } } : { error: { message, type, code: type } };
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const money = (n: number) => `$${n.toFixed(2)}`;

export const DEFAULT_UPSTREAMS: Record<Provider, string> = {
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
};

/** Headers that belong to one hop, or that we must control, never forwarded. */
const DROP_REQUEST = new Set(["host", "connection", "content-length", "keep-alive", "transfer-encoding", "upgrade", "accept-encoding"]);
const DROP_RESPONSE = new Set(["connection", "content-length", "content-encoding", "keep-alive", "transfer-encoding"]);

export const TAG_FEATURE = "x-tollgate-feature";
export const TAG_USER = "x-tollgate-user";

/**
 * The gateway: `/openai/*` and `/anthropic/*` forward to the provider
 * unchanged (except for tollgate's own tag headers) and record what each call
 * cost. Clients only change their SDK's base URL.
 */
export function createProxy(opts: ProxyOptions) {
  const upstreams = { ...DEFAULT_UPSTREAMS, ...opts.upstreams };
  const doFetch = opts.fetchImpl ?? fetch;
  const injectStreamUsage = opts.injectStreamUsage ?? true;
  const now = opts.now ?? Date.now;
  const app = new Hono();

  const forward = (provider: Provider) => async (c: Context) => {
    const started = performance.now();
    const url = new URL(c.req.url);
    const endpoint = url.pathname.slice(`/${provider}`.length) || "/";
    const target = new URL(upstreams[provider].replace(/\/$/, "") + endpoint);
    target.search = url.search;

    const feature = c.req.header(TAG_FEATURE)?.trim() || null;
    const user = c.req.header(TAG_USER)?.trim() || null;

    // ---- which key? -------------------------------------------------------
    // OpenAI SDKs send "Authorization: Bearer", Anthropic's send "x-api-key".
    const presented = c.req.header("x-api-key") ?? c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    let vkey: VirtualKey | undefined;
    let upstreamKey: string | undefined;
    if (presented?.startsWith("tg_")) {
      const found = opts.store.keyByHash(hashKey(presented));
      if (!found || found.revokedAt) return providerError(provider, 401, "tollgate_invalid_key", "This tollgate key doesn't exist or was revoked.");
      if (found.provider !== provider) {
        return providerError(provider, 400, "tollgate_wrong_provider", `This tollgate key is for ${found.provider}; send it to /${found.provider}.`);
      }
      if (!opts.vault) return providerError(provider, 500, "tollgate_misconfigured", "tollgate has no TOLLGATE_SECRET, so it can't use stored keys.");
      vkey = found;
      upstreamKey = opts.vault.open(found.upstreamSealed);
    } else if (opts.requireKeys) {
      return providerError(provider, 401, "tollgate_key_required", "This gateway only accepts tollgate keys (tg_...).");
    }

    const headers = new Headers();
    for (const [k, v] of c.req.raw.headers) {
      const key = k.toLowerCase();
      if (!DROP_REQUEST.has(key) && !key.startsWith("x-tollgate-")) headers.set(k, v);
    }
    // Uncompressed responses, so usage can be read as they stream past.
    headers.set("accept-encoding", "identity");
    if (upstreamKey) {
      headers.delete("authorization");
      headers.delete("x-api-key");
      if (provider === "anthropic") headers.set("x-api-key", upstreamKey);
      else headers.set("authorization", `Bearer ${upstreamKey}`);
    }

    let body: ArrayBuffer | string | undefined = ["GET", "HEAD"].includes(c.req.method) ? undefined : await c.req.arrayBuffer();
    let requested: { model?: unknown; stream?: unknown; stream_options?: { include_usage?: unknown } } = {};
    if (body && c.req.header("content-type")?.includes("json")) {
      try {
        requested = JSON.parse(new TextDecoder().decode(body));
        // OpenAI only reports usage on a streamed chat completion if asked to.
        if (
          provider === "openai" &&
          injectStreamUsage &&
          requested.stream === true &&
          endpoint.endsWith("/chat/completions") &&
          requested.stream_options?.include_usage === undefined
        ) {
          requested = { ...requested, stream_options: { ...requested.stream_options, include_usage: true } };
          body = JSON.stringify(requested);
        }
      } catch {
        /* not JSON after all: forward untouched */
      }
    }
    const requestedModel = typeof requested.model === "string" ? requested.model : null;

    const record = (status: number, metered: Metered, stream: boolean, error: string | null, cache?: { saved: number }) => {
      const usage = metered.usage ?? EMPTY_USAGE;
      const model = metered.model ?? requestedModel;
      const call = opts.store.addCall({
        keyId: vkey?.id ?? null,
        cacheHit: cache !== undefined,
        saved: cache?.saved ?? 0,
        at: now(),
        provider,
        endpoint,
        model,
        feature,
        user,
        status,
        latencyMs: Math.round(performance.now() - started),
        stream,
        usage,
        cost: cache ? 0 : model && metered.usage ? costOf(model, usage, opts.prices) : metered.usage ? null : 0,
        error,
      });
      opts.onCall?.(call);
      return call;
    };

    // ---- budgets: checked before spending anything ----------------------------
    // A budget stops new calls once it's used up; the call that crosses the line
    // still completes, because its cost is only known afterwards.
    const over = (spent: number, limit: number, what: string, period: string) => {
      const message = `${what} has used ${money(spent)} of its ${money(limit)} ${period === "day" ? "daily" : "monthly"} budget.`;
      record(429, { model: null, usage: null }, false, message);
      return providerError(provider, 429, "tollgate_budget_exceeded", message);
    };
    if (vkey?.budgetUsd != null) {
      const spent = opts.store.spend(periodStart(vkey.budgetPeriod, now()), { keyId: vkey.id });
      if (spent >= vkey.budgetUsd) return over(spent, vkey.budgetUsd, `Key "${vkey.name}"`, vkey.budgetPeriod);
    }
    for (const b of opts.store.listBudgets()) {
      const tag = b.scope === "feature" ? feature : user;
      if (tag !== b.value) continue;
      const spent = opts.store.spend(periodStart(b.period, now()), b.scope === "feature" ? { feature: tag } : { user: tag });
      if (spent >= b.amountUsd) return over(spent, b.amountUsd, `${b.scope === "feature" ? "Feature" : "User"} "${tag}"`, b.period);
    }

    // ---- cache: identical non-streamed requests, opt-in per key -------------
    const cacheable = !!vkey && vkey.cacheTtl > 0 && c.req.method === "POST" && requested.stream !== true && body !== undefined;
    const cacheKey = cacheable ? digest(vkey!.id, provider, endpoint, url.search, typeof body === "string" ? body : new TextDecoder().decode(body)) : null;
    if (cacheKey) {
      const hit = opts.store.cacheGet(cacheKey, now());
      if (hit) {
        const call = record(hit.status, meterJson(provider, JSON.parse(new TextDecoder().decode(hit.body))), false, null, { saved: hit.cost });
        return new Response(Buffer.from(hit.body), {
          status: hit.status,
          headers: { "content-type": hit.contentType, "x-tollgate-cache": "hit", "x-tollgate-cost-usd": "0.000000", "x-tollgate-call-id": call.id },
        });
      }
    }

    let upstream: Response;
    try {
      upstream = await doFetch(target, { method: c.req.method, headers, body, redirect: "manual" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record(502, { model: null, usage: null }, false, `upstream unreachable: ${message}`);
      return c.json({ error: { type: "tollgate_upstream_error", message: `Couldn't reach ${provider}: ${message}` } }, 502);
    }

    const outHeaders = new Headers();
    for (const [k, v] of upstream.headers) if (!DROP_RESPONSE.has(k.toLowerCase())) outHeaders.set(k, v);

    const isStream = upstream.headers.get("content-type")?.includes("text/event-stream") ?? false;
    if (isStream && upstream.body) {
      const meter = new StreamMeter(provider);
      const metering = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, ctl) {
          meter.push(chunk);
          ctl.enqueue(chunk);
        },
        flush() {
          record(upstream.status, meter.result(), true, upstream.ok ? null : `HTTP ${upstream.status}`);
        },
      });
      return new Response(upstream.body.pipeThrough(metering), { status: upstream.status, headers: outHeaders });
    }

    const raw = await upstream.arrayBuffer();
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      parsed = undefined;
    }
    const metered = meterJson(provider, parsed);
    const call = record(upstream.status, metered, false, upstream.ok ? null : errorMessage(parsed, upstream.status));
    if (call.cost !== null) outHeaders.set("x-tollgate-cost-usd", call.cost.toFixed(6));
    outHeaders.set("x-tollgate-call-id", call.id);
    if (cacheKey) {
      outHeaders.set("x-tollgate-cache", "miss");
      if (upstream.status === 200 && metered.usage) {
        opts.store.cachePut(
          cacheKey,
          vkey!.cacheTtl,
          { status: 200, contentType: upstream.headers.get("content-type") ?? "application/json", body: new Uint8Array(raw), cost: call.cost ?? 0 },
          now(),
        );
      }
    }
    return new Response(raw, { status: upstream.status, headers: outHeaders });
  };

  app.all("/openai/*", forward("openai"));
  app.all("/anthropic/*", forward("anthropic"));
  return app;
}

function errorMessage(body: unknown, status: number): string {
  const e = (body as { error?: { message?: unknown } } | undefined)?.error;
  return typeof e?.message === "string" ? e.message.slice(0, 500) : `HTTP ${status}`;
}
