import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { DEFAULT_PRICES, type Price } from "./prices.js";
import { createProxy } from "./proxy.js";
import { Store } from "./store.js";

const port = Number(process.env.PORT ?? 8788);
const dbPath = process.env.TOLLGATE_DB ?? "tollgate.db";

function loadPrices(): Record<string, Price> {
  const file = process.env.TOLLGATE_PRICES;
  if (!file) return DEFAULT_PRICES;
  // Same shape as DEFAULT_PRICES; entries replace or add models.
  const overrides = JSON.parse(readFileSync(file, "utf8")) as Record<string, Price>;
  console.log(`  prices: ${Object.keys(overrides).length} overrides from ${file}`);
  return { ...DEFAULT_PRICES, ...overrides };
}

const store = new Store(dbPath);
const app = createProxy({
  store,
  prices: loadPrices(),
  upstreams: {
    ...(process.env.TOLLGATE_OPENAI_BASE && { openai: process.env.TOLLGATE_OPENAI_BASE }),
    ...(process.env.TOLLGATE_ANTHROPIC_BASE && { anthropic: process.env.TOLLGATE_ANTHROPIC_BASE }),
  },
  injectStreamUsage: process.env.TOLLGATE_INJECT_STREAM_USAGE !== "false",
});

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`tollgate listening on http://localhost:${info.port}`);
  console.log(`  OpenAI base URL:    http://localhost:${info.port}/openai/v1`);
  console.log(`  Anthropic base URL: http://localhost:${info.port}/anthropic`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    store.close();
    process.exit(0);
  });
}
