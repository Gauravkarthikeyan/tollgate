import { describe, expect, it } from "vitest";
import { meterJson, StreamMeter } from "./usage.js";

const enc = new TextEncoder();
function stream(provider: "openai" | "anthropic", text: string, splitEvery = 7) {
  const m = new StreamMeter(provider);
  // Feed in awkward slices: SSE lines and even UTF-8 characters can be split across chunks.
  const bytes = enc.encode(text);
  for (let i = 0; i < bytes.length; i += splitEvery) m.push(bytes.subarray(i, i + splitEvery));
  return m.result();
}
const sse = (events: [string | null, unknown][]) =>
  events.map(([name, data]) => `${name ? `event: ${name}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`).join("");

describe("meterJson", () => {
  it("Anthropic: separates cache reads and the two cache-write TTLs", () => {
    const m = meterJson("anthropic", {
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 120,
        output_tokens: 900,
        cache_read_input_tokens: 40_000,
        cache_creation_input_tokens: 3000,
        cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 },
      },
    });
    expect(m).toEqual({ model: "claude-opus-5-5", usage: { input: 120, output: 900, cacheRead: 40_000, cacheWrite5m: 1000, cacheWrite1h: 2000 } });
  });

  it("Anthropic: without the TTL breakdown, writes count as 5-minute", () => {
    expect(meterJson("anthropic", { model: "x", usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 50 } }).usage?.cacheWrite5m).toBe(50);
  });

  it("OpenAI Chat Completions: cached tokens come out of the prompt count", () => {
    const m = meterJson("openai", {
      model: "gpt-5.4-2026-03-05",
      usage: { prompt_tokens: 1000, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 800 }, completion_tokens_details: { reasoning_tokens: 200 } },
    });
    expect(m.usage).toEqual({ input: 200, output: 300, cacheRead: 800, cacheWrite5m: 0, cacheWrite1h: 0 });
  });

  it("OpenAI Responses API", () => {
    const m = meterJson("openai", { model: "gpt-6.2-sol", usage: { input_tokens: 500, output_tokens: 50, input_tokens_details: { cached_tokens: 100 } } });
    expect(m.usage).toMatchObject({ input: 400, cacheRead: 100, output: 50 });
  });

  it("no usage, no guess", () => {
    expect(meterJson("openai", { error: { message: "bad key" } })).toEqual({ model: null, usage: null });
    expect(meterJson("openai", "not an object")).toEqual({ model: null, usage: null });
  });
});

describe("StreamMeter", () => {
  it("Anthropic: input side from message_start, cumulative output from message_delta", () => {
    const text = sse([
      ["message_start", { type: "message_start", message: { model: "claude-sonnet-5-5", usage: { input_tokens: 25, cache_read_input_tokens: 9000, output_tokens: 1 } } }],
      ["content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: "héllo 👋" } }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 412 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
    expect(stream("anthropic", text)).toEqual({
      model: "claude-sonnet-5-5",
      usage: { input: 25, output: 412, cacheRead: 9000, cacheWrite5m: 0, cacheWrite1h: 0 },
    });
  });

  it("OpenAI Chat Completions: the final usage chunk", () => {
    const text = sse([
      [null, { model: "gpt-5.4-mini", choices: [{ delta: { content: "Hi" } }] }],
      [null, { model: "gpt-5.4-mini", choices: [], usage: { prompt_tokens: 60, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 0 } } }],
      [null, "[DONE]"],
    ]);
    expect(stream("openai", text, 5)).toMatchObject({ model: "gpt-5.4-mini", usage: { input: 60, output: 9 } });
  });

  it("OpenAI Responses API: response.completed", () => {
    const text = sse([
      ["response.output_text.delta", { type: "response.output_text.delta", delta: "Hi" }],
      ["response.completed", { type: "response.completed", response: { model: "gpt-6.2-sol", usage: { input_tokens: 70, output_tokens: 12, input_tokens_details: { cached_tokens: 64 } } } }],
    ]);
    expect(stream("openai", text)).toMatchObject({ model: "gpt-6.2-sol", usage: { input: 6, cacheRead: 64, output: 12 } });
  });

  it("a stream without usage reports none", () => {
    expect(stream("openai", sse([[null, { model: "gpt-5", choices: [] }], [null, "[DONE]"]])).usage).toBeNull();
  });
});
