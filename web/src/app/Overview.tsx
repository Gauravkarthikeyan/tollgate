import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { count, duration, percent, usd } from "../lib/format";
import type { Breakdown, Summary } from "../lib/types";
import { Skeleton } from "../ui/Skeleton";
import { SpendChart } from "./SpendChart";

const RANGES = [7, 30, 90] as const;

export function Overview({ refreshKey }: { refreshKey: number }) {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .summary(days)
      .then((r) => live && (setS(r), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [days, refreshKey]);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-balance">Overview</h1>
          <p className="mt-1 text-sm text-muted">What your AI features cost, and who's spending it.</p>
        </div>
        <div className="inline-flex rounded-lg border border-line bg-surface p-0.5" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={days === r}
              onClick={() => setDays(r)}
              className={cn("rounded-md px-3 py-1 text-sm transition-colors duration-150", days === r ? "bg-raised font-medium text-fg" : "text-muted hover:text-fg")}
            >
              {r} days
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-6 rounded-lg border border-danger/30 bg-danger/5 px-4 py-3 text-sm text-danger">
          Couldn't load the summary: {error}
        </p>
      )}

      {!s ? (
        <div className="mt-8 space-y-6" aria-label="Loading">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-28 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <>
          <dl className="mt-8 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <Stat label="Spend" value={usd(s.totals.spend)} note={`last ${days} days`} hero />
            <Stat label="Saved by cache" value={usd(s.totals.saved)} note={`${count(s.totals.cacheHits)} cache hits`} />
            <Stat label="Calls" value={count(s.totals.calls)} note={s.totals.avgLatencyMs ? `${duration(s.totals.avgLatencyMs)} on average` : "none yet"} />
            <Stat
              label="Failed calls"
              value={count(s.totals.errors)}
              note={s.totals.calls ? `${percent(s.totals.errors, s.totals.calls)} of calls` : "none yet"}
              tone={s.totals.errors > 0 ? "warn" : undefined}
            />
          </dl>

          {s.totals.unpriced > 0 && (
            <p className="mt-4 text-sm text-muted">
              {count(s.totals.unpriced)} call{s.totals.unpriced === 1 ? " used a model" : "s used models"} with no known price, so{" "}
              {s.totals.unpriced === 1 ? "it isn't" : "they aren't"} in these totals. Add the price with TOLLGATE_PRICES.
            </p>
          )}

          <section className="mt-6 rounded-xl border border-line bg-surface p-5">
            {s.totals.calls === 0 ? (
              <div className="py-12 text-center">
                <p className="font-medium">No calls yet</p>
                <p className="mt-1 text-sm text-muted">Point an SDK at tollgate and spend shows up here. The Setup page has the two lines to change.</p>
              </div>
            ) : (
              <SpendChart daily={s.daily} />
            )}
          </section>

          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <BreakdownCard title="By feature" rows={s.byFeature} total={s.totals.spend} empty="Untagged" hint="x-tollgate-feature" />
            <BreakdownCard title="By user" rows={s.byUser} total={s.totals.spend} empty="Untagged" hint="x-tollgate-user" />
            <BreakdownCard title="By model" rows={s.byModel} total={s.totals.spend} empty="Unknown" mono />
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, note, hero, tone }: { label: string; value: string; note: string; hero?: boolean; tone?: "warn" }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 sm:p-5">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={cn("mt-2 font-mono tabular-nums", hero ? "text-2xl font-medium sm:text-3xl" : "text-xl sm:text-2xl", tone === "warn" && "text-warn")}>{value}</dd>
      <dd className="mt-1 text-xs text-faint">{note}</dd>
    </div>
  );
}

function BreakdownCard({ title, rows, total, empty, hint, mono }: { title: string; rows: Breakdown[]; total: number; empty: string; hint?: string; mono?: boolean }) {
  return (
    <section className="rounded-xl border border-line bg-surface p-5">
      <h2 className="text-sm font-medium">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-muted">Nothing in this range.</p>
      ) : (
        <ul className="mt-4 space-y-3.5">
          {rows.map((r) => {
            const share = total > 0 ? r.spend / total : 0;
            return (
              <li key={r.name ?? "∅"}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className={cn("min-w-0 truncate", mono && "font-mono text-[13px]", r.name === null && "italic text-muted")} title={r.name ?? undefined}>
                    {r.name ?? empty}
                  </span>
                  <span className="shrink-0 font-mono text-[13px] tabular-nums">
                    {usd(r.spend)} <span className="text-faint">· {percent(r.spend, total)}</span>
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 rounded-full bg-raised" aria-hidden>
                  <div className="h-full rounded-full bg-series" style={{ width: `${Math.max(share * 100, r.spend > 0 ? 1.5 : 0)}%` }} />
                </div>
                <p className="mt-1 text-xs text-faint tabular-nums">
                  {count(r.calls)} call{r.calls === 1 ? "" : "s"}
                  {r.saved > 0 && ` · saved ${usd(r.saved)}`}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {hint && rows.every((r) => r.name === null) && rows.length > 0 && (
        <p className="mt-4 text-xs text-faint">
          Tag requests with <code className="font-mono">{hint}</code> to split this up.
        </p>
      )}
    </section>
  );
}
