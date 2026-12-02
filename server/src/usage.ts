import { EMPTY_USAGE, type Provider, type Usage } from "./prices.js";

/** What we learn from a provider's response: the model that answered and the tokens it billed. */
export interface Metered {
  model: string | null;
  usage: Usage | null;
}

type Json = Record<string, unknown>;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" ? (v as Json) : undefined);

/**
 * Anthropic `usage`: input_tokens excludes cache reads and writes; writes are
 * split by TTL in `cache_creation` when present (otherwise treated as 5-minute).
 */
export function anthropicUsage(u: Json): Usage {
  const write = num(u.cache_creation_input_tokens) ?? 0;
  const split = obj(u.cache_creation);
  const w1h = num(split?.ephemeral_1h_input_tokens) ?? 0;
  const w5m = split ? (num(split.ephemeral_5m_input_tokens) ?? Math.max(0, write - w1h)) : write;
  return {
    input: num(u.input_tokens) ?? 0,
    output: num(u.output_tokens) ?? 0,
    cacheRead: num(u.cache_read_input_tokens) ?? 0,
    cacheWrite5m: w5m,
    cacheWrite1h: w1h,
  };
}

/**
 * OpenAI `usage`, from either Chat Completions (prompt_tokens /
 * completion_tokens) or the Responses API (input_tokens / output_tokens).
 * In both, the prompt count INCLUDES cached tokens, so they are subtracted to
 * avoid billing them twice. Reasoning tokens are already inside the output count.
 */
export function openaiUsage(u: Json): Usage {
  const prompt = num(u.prompt_tokens) ?? num(u.input_tokens) ?? 0;
  const output = num(u.completion_tokens) ?? num(u.output_tokens) ?? 0;
  const details = obj(u.prompt_tokens_details) ?? obj(u.input_tokens_details);
  const cached = Math.min(prompt, num(details?.cached_tokens) ?? 0);
  return { ...EMPTY_USAGE, input: prompt - cached, cacheRead: cached, output };
}

/** A complete (non-streaming) JSON response body. */
export function meterJson(provider: Provider, body: unknown): Metered {
  const b = obj(body);
  if (!b) return { model: null, usage: null };
  // Responses API wraps nothing; Chat Completions and Messages put usage at the top level.
  const usage = obj(b.usage);
  const model = typeof b.model === "string" ? b.model : null;
  if (!usage) return { model, usage: null };
  return { model, usage: provider === "anthropic" ? anthropicUsage(usage) : openaiUsage(usage) };
}

/**
 * Reads a Server-Sent Events stream as it passes through, without buffering
 * the whole response, and keeps the latest usage it has seen.
 *
 * - Anthropic: `message_start` carries the model and input-side usage;
 *   `message_delta` carries the cumulative output_tokens (and sometimes the
 *   input side again). Later values win, field by field.
 * - OpenAI Chat Completions: the final chunk carries `usage` when the request
 *   set `stream_options.include_usage`.
 * - OpenAI Responses API: `response.completed` carries `response.usage`.
 */
export class StreamMeter {
  private buffer = "";
  private model: string | null = null;
  private anthropicRaw: Json = {};
  private openai: Usage | null = null;
  private decoder = new TextDecoder();

  constructor(private readonly provider: Provider) {}

  push(chunk: Uint8Array): void {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).replace(/\r$/, "");
      this.buffer = this.buffer.slice(nl + 1);
      if (line.startsWith("data:")) this.onData(line.slice(5).trim());
    }
  }

  private onData(data: string): void {
    if (!data || data === "[DONE]") return;
    let event: Json;
    try {
      event = JSON.parse(data) as Json;
    } catch {
      return;
    }
    if (this.provider === "anthropic") {
      const message = obj(event.message);
      if (typeof message?.model === "string") this.model = message.model;
      const usage = obj(event.usage) ?? obj(message?.usage);
      if (usage) {
        for (const [k, v] of Object.entries(usage)) {
          if (v !== null && v !== undefined) this.anthropicRaw[k] = v;
        }
      }
      return;
    }
    const response = obj(event.response);
    if (typeof event.model === "string") this.model = event.model;
    if (typeof response?.model === "string") this.model = response.model;
    const usage = obj(event.usage) ?? obj(response?.usage);
    if (usage) this.openai = openaiUsage(usage);
  }

  result(): Metered {
    if (this.provider === "anthropic") {
      const seen = Object.keys(this.anthropicRaw).length > 0;
      return { model: this.model, usage: seen ? anthropicUsage(this.anthropicRaw) : null };
    }
    return { model: this.model, usage: this.openai };
  }
}
