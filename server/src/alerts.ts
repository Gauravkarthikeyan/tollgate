import { periodStart, type Alert, type Call, type Period, type Store } from "./store.js";

/** Percent of a budget at which an alert goes out, once per period each. */
export const THRESHOLDS = [80, 100] as const;

export interface AlertOptions {
  store: Store;
  /** Where alerts are POSTed: a Slack or Discord incoming webhook, or any URL that takes JSON. */
  url: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Runs a retry later. Defaults to an unref'd `setTimeout`; tests pass their own. */
  schedule?: (run: () => void, ms: number) => void;
}

/** Waits before each retry of a failed delivery: 30 s, 2 min, 10 min. */
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const;

interface Watched {
  ref: string;
  label: string;
  limit: number;
  period: Period;
  where: { keyId?: string; feature?: string; user?: string };
}

/**
 * The request body for `url`. Discord webhooks need `content`; everything else
 * gets Slack's `text`. Feature and user names come from request headers, so
 * neither format may turn them into mentions: Discord's `allowed_mentions` is
 * emptied, and Slack's control characters are escaped (`<!channel>` stays text).
 */
export function alertBody(url: string, text: string, extra: Record<string, unknown> = {}): string {
  if (isDiscord(url)) {
    return JSON.stringify({ content: text, allowed_mentions: { parse: [] }, ...extra });
  }
  const slackText = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return JSON.stringify({ text: slackText, ...extra });
}

function isDiscord(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)discord(app)?\.com$/.test(u.hostname) && u.pathname.startsWith("/api/webhooks/");
  } catch {
    return false;
  }
}

const money = (n: number) => `$${n.toFixed(2)}`;

/** When the period that started at `start` ends (UTC), for "blocked until …". */
function periodEnd(period: Period, start: number): Date {
  const d = new Date(start);
  return period === "day" ? new Date(start + 86_400_000) : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

/**
 * Watches spend after every call and sends one alert when a budget reaches
 * 80% and one when it reaches 100%. Alerts are claimed in the database before
 * sending, so a restart or two concurrent calls never send the same one twice.
 */
export class BudgetAlerts {
  private readonly now: () => number;
  private readonly doFetch: typeof fetch;
  private readonly schedule: (run: () => void, ms: number) => void;

  constructor(private readonly opts: AlertOptions) {
    this.now = opts.now ?? Date.now;
    this.doFetch = opts.fetchImpl ?? fetch;
    this.schedule = opts.schedule ?? ((run, ms) => setTimeout(run, ms).unref());
  }

  /** Budgets this call counts against. */
  private watched(call: Call): Watched[] {
    const out: Watched[] = [];
    const key = call.keyId ? this.opts.store.getKey(call.keyId) : undefined;
    if (key?.budgetUsd != null) {
      out.push({ ref: `key:${key.id}`, label: `Key "${key.name}"`, limit: key.budgetUsd, period: key.budgetPeriod, where: { keyId: key.id } });
    }
    for (const b of this.opts.store.listBudgets()) {
      const tag = b.scope === "feature" ? call.feature : call.user;
      if (tag !== b.value) continue;
      const label = `${b.scope === "feature" ? "Feature" : "User"} "${b.value}"`;
      out.push({ ref: `${b.scope}:${b.value}`, label, limit: b.amountUsd, period: b.period, where: b.scope === "feature" ? { feature: tag } : { user: tag } });
    }
    return out;
  }

  /** Call after each recorded call. Resolves once any alerts are delivered (or failed). */
  async afterCall(call: Call): Promise<Alert[]> {
    if (!call.cost) return []; // free calls (cache hits, blocked calls) can't cross a line
    const sent: Alert[] = [];
    for (const w of this.watched(call)) {
      const start = periodStart(w.period, this.now());
      // Summed floats drift (0.3 + 0.3 + 0.3 = 0.8999…); round to micro-dollars.
      const spent = Math.round(this.opts.store.spend(start, w.where) * 1e6) / 1e6;
      const pct = (spent / w.limit) * 100;
      // Only the highest line crossed: a call that jumps from 50% to 105% sends one alert.
      const threshold = [...THRESHOLDS].reverse().find((t) => pct >= t);
      if (!threshold) continue;
      const kind = w.period === "day" ? "daily" : "monthly";
      const message =
        threshold === 100
          ? `${w.label} is over its ${kind} budget: ${money(spent)} of ${money(w.limit)}. New calls are blocked until ${periodEnd(w.period, start).toISOString().slice(0, 16).replace("T", " ")} UTC.`
          : `${w.label} has used ${Math.floor(pct)}% of its ${kind} budget: ${money(spent)} of ${money(w.limit)}.`;
      const alert = this.opts.store.claimAlert({ budget: w.ref, periodStart: start, threshold, message }, this.now());
      if (alert) sent.push(await this.deliver(alert, { spent, limit: w.limit, period: w.period }));
    }
    return sent;
  }

  /** A one-off message to check the webhook from the dashboard. Not recorded. */
  async sendTest(): Promise<{ ok: boolean; error: string | null }> {
    try {
      const res = await this.doFetch(this.opts.url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "tollgate-alerts" },
        body: alertBody(this.opts.url, "tollgate: test alert. Budget alerts will arrive here at 80% and 100% of each budget."),
        signal: AbortSignal.timeout(5_000),
      });
      return { ok: res.ok, error: res.ok ? null : `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Sends one alert. A failure is recorded and retried in the background after
   * each of RETRY_DELAYS_MS; the last error says how many attempts were made.
   * Retries live in this process only, so a restart drops the ones pending.
   */
  private async deliver(alert: Alert, figures: { spent: number; limit: number; period: Period }, attempt = 1): Promise<Alert> {
    let error: string | null;
    try {
      const res = await this.doFetch(this.opts.url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "tollgate-alerts" },
        body: alertBody(this.opts.url, `tollgate: ${alert.message}`, {
          tollgate: { id: alert.id, budget: alert.budget, threshold: alert.threshold, ...figures, periodStart: new Date(alert.periodStart).toISOString() },
        }),
        signal: AbortSignal.timeout(5_000),
      });
      error = res.ok ? null : `HTTP ${res.status}`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (error && attempt > 1) error += ` (after ${attempt} attempts)`;
    this.opts.store.markAlert(alert.id, error === null, error);
    const delay = RETRY_DELAYS_MS[attempt - 1];
    if (error && delay !== undefined) {
      this.schedule(() => void this.deliver(alert, figures, attempt + 1).catch(() => {}), delay);
    }
    return { ...alert, delivered: error === null, error };
  }
}
