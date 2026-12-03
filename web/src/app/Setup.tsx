import { CopyButton } from "../ui/CopyButton";

function Snippet({ title, code }: { title: string; code: string }) {
  return (
    <section className="rounded-xl border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <h2 className="text-sm font-medium">{title}</h2>
        <CopyButton text={code} label="Copy" showLabel />
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed">{code}</pre>
    </section>
  );
}

export function Setup() {
  const origin = window.location.origin;
  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-8 md:px-8">
      <h1 className="text-2xl font-semibold">Setup</h1>
      <p className="mt-1 text-sm text-muted text-pretty">
        Change the base URL in your SDK. Use a tollgate key from the Keys page, or keep your provider key: it's passed through untouched. The two
        headers are optional; they're what makes the per-feature and per-user numbers work.
      </p>

      <div className="mt-8 space-y-5">
        <Snippet
          title="OpenAI SDK (TypeScript)"
          code={`import OpenAI from "openai";

const openai = new OpenAI({
  baseURL: "${origin}/openai/v1",
  apiKey: process.env.TOLLGATE_KEY, // tg_...
  defaultHeaders: { "x-tollgate-feature": "support-bot" },
});

await openai.chat.completions.create(
  { model: "gpt-5.4-mini", messages: [{ role: "user", content: "Hi" }] },
  { headers: { "x-tollgate-user": customer.id } },
);`}
        />
        <Snippet
          title="Anthropic SDK (Python)"
          code={`import os

import anthropic

client = anthropic.Anthropic(
    base_url="${origin}/anthropic",
    api_key=os.environ["TOLLGATE_KEY"],  # tg_...
    default_headers={"x-tollgate-feature": "summaries"},
)`}
        />
        <Snippet
          title="curl"
          code={`curl ${origin}/openai/v1/chat/completions \\
  -H "authorization: Bearer $TOLLGATE_KEY" \\
  -H "content-type: application/json" \\
  -H "x-tollgate-feature: search" \\
  -d '{"model":"gpt-5.4-mini","messages":[{"role":"user","content":"Hi"}]}'`}
        />
      </div>
    </div>
  );
}
