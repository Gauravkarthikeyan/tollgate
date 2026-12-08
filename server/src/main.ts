import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { callFeed, createAdmin } from "./admin.js";
import { BudgetAlerts } from "./alerts.js";
import { Vault } from "./crypto.js";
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
const prices = loadPrices();
const vault = process.env.TOLLGATE_SECRET ? new Vault(process.env.TOLLGATE_SECRET) : undefined;
const adminToken = process.env.TOLLGATE_ADMIN_TOKEN || undefined;
const alerts = process.env.TOLLGATE_ALERT_WEBHOOK ? new BudgetAlerts({ store, url: process.env.TOLLGATE_ALERT_WEBHOOK }) : undefined;

const app = new Hono();
app.route("/api", createAdmin({ store, vault, token: adminToken, prices, alerts }));
const proxy = createProxy({
  store,
  prices,
  vault,
  requireKeys: process.env.TOLLGATE_REQUIRE_KEYS === "true",
  onCall: (call) => {
    callFeed.emit("call", call);
    // Off the request path: a slow webhook never delays an API response.
    void alerts?.afterCall(call).catch((err) => console.error("budget alert failed:", err));
  },
  upstreams: {
    ...(process.env.TOLLGATE_OPENAI_BASE && { openai: process.env.TOLLGATE_OPENAI_BASE }),
    ...(process.env.TOLLGATE_ANTHROPIC_BASE && { anthropic: process.env.TOLLGATE_ANTHROPIC_BASE }),
  },
  injectStreamUsage: process.env.TOLLGATE_INJECT_STREAM_USAGE !== "false",
});
app.route("/", proxy);

// The dashboard (web/dist). Registered after the API and the proxy routes, so
// the single-page-app fallback never answers an /api, /openai or /anthropic call.
const webDist = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
if (existsSync(webDist)) {
  const index = readFileSync(join(webDist, "index.html"), "utf8");
  app.use("/*", serveStatic({ root: webDist }));
  app.get("*", (c) => c.html(index));
}

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`tollgate listening on http://localhost:${info.port}`);
  console.log(`  OpenAI base URL:    http://localhost:${info.port}/openai/v1`);
  console.log(`  Anthropic base URL: http://localhost:${info.port}/anthropic`);
  if (!vault) console.log("  TOLLGATE_SECRET not set: tollgate keys are off, provider keys pass straight through.");
  console.log(alerts ? "  budget alerts: on (80% and 100%, once per period)" : "  TOLLGATE_ALERT_WEBHOOK not set: budget alerts are off.");
  if (!adminToken) console.log("  TOLLGATE_ADMIN_TOKEN not set: the dashboard and /api are open to anyone who can reach this port.");
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    store.close();
    process.exit(0);
  });
}
