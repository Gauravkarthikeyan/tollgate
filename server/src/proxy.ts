import { Hono, type Context } from "hono";
import { costOf, EMPTY_USAGE, type Price, type Provider } from "./prices.js";
import type { Call, Store } from "./store.js";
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
}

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
  const app = new Hono();

  const forward = (provider: Provider) => async (c: Context) => {
    const started = performance.now();
    const url = new URL(c.req.url);
    const endpoint = url.pathname.slice(`/${provider}`.length) || "/";
    const target = new URL(upstreams[provider].replace(/\/$/, "") + endpoint);
    target.search = url.search;

    const feature = c.req.header(TAG_FEATURE)?.trim() || null;
    const user = c.req.header(TAG_USER)?.trim() || null;
    const headers = new Headers();
    for (const [k, v] of c.req.raw.headers) {
      const key = k.toLowerCase();
      if (!DROP_REQUEST.has(key) && !key.startsWith("x-tollgate-")) headers.set(k, v);
    }
    // Uncompressed responses, so usage can be read as they stream past.
    headers.set("accept-encoding", "identity");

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

    const record = (status: number, metered: Metered, stream: boolean, error: string | null) => {
      const usage = metered.usage ?? EMPTY_USAGE;
      const model = metered.model ?? requestedModel;
      const call = opts.store.addCall({
        at: Date.now(),
        provider,
        endpoint,
        model,
        feature,
        user,
        status,
        latencyMs: Math.round(performance.now() - started),
        stream,
        usage,
        cost: model && metered.usage ? costOf(model, usage, opts.prices) : metered.usage ? null : 0,
        error,
      });
      opts.onCall?.(call);
      return call;
    };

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
