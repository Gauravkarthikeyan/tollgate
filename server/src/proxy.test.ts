import { afterEach, describe, expect, it } from "vitest";
import { createProxy } from "./proxy.js";
import { Store } from "./store.js";

let stores: Store[] = [];
afterEach(() => {
  stores.forEach((s) => s.close());
  stores = [];
});

type Handler = (req: Request) => Response | Promise<Response>;
function setup(handler: Handler) {
  const store = new Store(":memory:");
  stores.push(store);
  const seen: Request[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req.clone());
    return handler(req);
  }) as typeof fetch;
  return { app: createProxy({ store, fetchImpl }), store, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sseResponse = (text: string) => new Response(text, { headers: { "content-type": "text/event-stream" } });

describe("proxy", () => {
  it("forwards OpenAI calls untouched except for tollgate's tags, and prices them", async () => {
    const { app, store, seen } = setup(() =>
      json({ id: "chatcmpl-1", model: "gpt-5.4-2026-03-05", usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 0 } } }),
    );
    const res = await app.request("/openai/v1/chat/completions?x=1", {
      method: "POST",
      headers: { authorization: "Bearer sk-test", "content-type": "application/json", "x-tollgate-feature": "support-bot", "x-tollgate-user": "cus_42" },
      body: JSON.stringify({ model: "gpt-5.4", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { id: string }).id).toBe("chatcmpl-1");

    const up = seen[0]!;
    expect(up.url).toBe("https://api.openai.com/v1/chat/completions?x=1");
    expect(up.headers.get("authorization")).toBe("Bearer sk-test");
    expect(up.headers.get("x-tollgate-feature")).toBeNull();

    // gpt-5.4: $2.50 in, $15 out per 1M -> 0.0025 + 0.003
    expect(res.headers.get("x-tollgate-cost-usd")).toBe("0.005500");
    const [call] = store.recentCalls();
    expect(call).toMatchObject({ provider: "openai", endpoint: "/v1/chat/completions", model: "gpt-5.4-2026-03-05", feature: "support-bot", user: "cus_42", status: 200, stream: false });
    expect(call!.cost).toBeCloseTo(0.0055);
  });

  it("asks OpenAI for usage on streamed chat completions and meters the stream as it passes", async () => {
    const body =
      'data: {"model":"gpt-5.4-mini","choices":[{"delta":{"content":"Hi"}}]}\n\n' +
      'data: {"model":"gpt-5.4-mini","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10}}\n\n' +
      "data: [DONE]\n\n";
    const { app, store, seen } = setup(() => sseResponse(body));
    const res = await app.request("/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-5.4-mini", stream: true, messages: [] }),
    });
    expect(await res.text()).toBe(body);
    expect(JSON.parse(await seen[0]!.text())).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    const [call] = store.recentCalls();
    expect(call).toMatchObject({ stream: true, model: "gpt-5.4-mini", usage: { input: 100, output: 10 } });
    // $0.75 / $4.50 per 1M
    expect(call!.cost).toBeCloseTo((100 * 0.75 + 10 * 4.5) / 1e6);
  });

  it("leaves include_usage alone when the client set it", async () => {
    const { app, seen } = setup(() => sseResponse("data: [DONE]\n\n"));
    await (
      await app.request("/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-5", stream: true, stream_options: { include_usage: false } }),
      })
    ).text();
    expect(JSON.parse(await seen[0]!.text()).stream_options).toEqual({ include_usage: false });
  });

  it("meters Anthropic streams and keeps the api key header", async () => {
    const body =
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":10,"cache_read_input_tokens":50000,"output_tokens":1}}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":800}}\n\n';
    const { app, store, seen } = setup(() => sseResponse(body));
    const res = await app.request("/anthropic/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "sk-ant-test", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "claude-opus-5-5", stream: true }),
    });
    await res.text();
    expect(seen[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0]!.headers.get("x-api-key")).toBe("sk-ant-test");
    const [call] = store.recentCalls();
    // 10 * $4 + 50000 * $0.20 + 800 * $20, per 1M
    expect(call!.cost).toBeCloseTo((10 * 4 + 50_000 * 0.2 + 800 * 20) / 1e6);
  });

  it("records provider errors with their message and no cost", async () => {
    const { app, store } = setup(() => json({ error: { message: "Incorrect API key provided" } }, 401));
    const res = await app.request("/openai/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol" }),
    });
    expect(res.status).toBe(401);
    expect(store.recentCalls()[0]).toMatchObject({ status: 401, model: "gpt-6.2-sol", cost: 0, error: "Incorrect API key provided" });
  });

  it("answers 502 when the provider is unreachable, and records it", async () => {
    const { app, store } = setup(() => {
      throw new Error("getaddrinfo ENOTFOUND api.openai.com");
    });
    const res = await app.request("/openai/v1/models");
    expect(res.status).toBe(502);
    expect(store.recentCalls()[0]!.error).toContain("ENOTFOUND");
  });

  it("marks calls to unknown models as unpriced instead of guessing", async () => {
    const { app, store } = setup(() => json({ model: "ft:gpt-5.4:acme:triage:abc", usage: { prompt_tokens: 10, completion_tokens: 1 } }));
    await app.request("/openai/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(store.recentCalls()[0]!.cost).toBeNull();
  });
});
