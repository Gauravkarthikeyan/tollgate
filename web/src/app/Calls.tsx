import { ChevronRight, Download, Zap } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { count, duration, relativeTime, usd } from "../lib/format";
import type { Call } from "../lib/types";
import { Skeleton } from "../ui/Skeleton";

const field = "h-8 rounded-md border border-line bg-surface px-2.5 text-sm outline-none transition-colors placeholder:text-faint focus:border-accent";

export function Calls({ live }: { live: Call[] }) {
  const [filter, setFilter] = useState({ feature: "", user: "", model: "" });
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const params = Object.fromEntries(Object.entries(filter).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
  const key = JSON.stringify([params, errorsOnly]);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      void api.calls({ ...params, ...(errorsOnly ? { errors: "1" } : {}) }).then((r) => alive && setCalls(r));
    }, 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Merge calls that arrived live and match the current filter.
  const matches = (c: Call) =>
    (!params.feature || c.feature === params.feature) &&
    (!params.user || c.user === params.user) &&
    (!params.model || c.model === params.model) &&
    (!errorsOnly || c.status >= 400);
  const seen = new Set(calls?.map((c) => c.id));
  const fresh = live.filter((c) => matches(c) && !seen.has(c.id));
  const rows = calls ? [...fresh, ...calls] : null;

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 md:px-8">
      <h1 className="text-2xl font-semibold">Calls</h1>
      <p className="mt-1 text-sm text-muted">Every request through tollgate, newest first. New ones appear as they finish.</p>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {(["feature", "user", "model"] as const).map((k) => (
          <input
            key={k}
            aria-label={`Filter by ${k}`}
            placeholder={k}
            value={filter[k]}
            onChange={(e) => setFilter((f) => ({ ...f, [k]: e.target.value }))}
            className={cn(field, "w-36", k === "model" && "w-44 font-mono")}
          />
        ))}
        <label className="ml-1 inline-flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          Failed only
        </label>
        <a
          href={api.callsCsvUrl({ ...params, ...(errorsOnly ? { errors: "1" } : {}) })}
          download
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-sm text-muted transition-colors duration-150 hover:border-line-strong hover:text-fg"
        >
          <Download className="size-3.5" aria-hidden />
          Export CSV
        </a>
      </div>

      {/* Phones: a compact list, so the cost is visible without scrolling sideways. */}
      <ul className="mt-4 divide-y divide-line/70 rounded-xl border border-line bg-surface sm:hidden" aria-label="Calls">
        {rows === null ? (
          <li className="p-4">
            <Skeleton className="h-24" />
          </li>
        ) : rows.length === 0 ? (
          <li className="px-4 py-12 text-center text-sm text-muted">No calls to show.</li>
        ) : (
          rows.map((c) => (
            <li key={c.id} className={cn(fresh.includes(c) && "animate-[arrive_1.4s_ease-out]")}>
              <button type="button" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    {c.feature ?? <span className="italic text-faint">untagged</span>}
                    {c.user && <span className="text-faint"> · {c.user}</span>}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-xs text-muted">{c.model ?? "—"}</span>
                  <span className="mt-0.5 block text-xs text-faint tabular-nums">
                    {relativeTime(c.at)} · {duration(c.latencyMs)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-mono text-sm tabular-nums">{c.cacheHit ? <span className="text-ok">cached</span> : usd(c.cost, { precise: true })}</span>
                  <StatusBadge status={c.status} />
                </span>
              </button>
              {open === c.id && (
                <div className="px-4 pb-4">
                  <CallDetail call={c} />
                </div>
              )}
            </li>
          ))
        )}
      </ul>

      <div className="mt-4 hidden overflow-x-auto rounded-xl border border-line bg-surface sm:block">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="border-b border-line text-left text-xs text-muted">
            <tr>
              <th className="w-8" />
              <th className="px-3 py-2.5 font-medium">When</th>
              <th className="px-3 py-2.5 font-medium">Feature · user</th>
              <th className="px-3 py-2.5 font-medium">Model</th>
              <th className="px-3 py-2.5 text-right font-medium">Tokens in / out</th>
              <th className="px-3 py-2.5 text-right font-medium">Cost</th>
              <th className="px-3 py-2.5 text-right font-medium">Time</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows === null ? (
              Array.from({ length: 8 }, (_, i) => (
                <tr key={i}>
                  <td colSpan={8} className="px-3 py-2">
                    <Skeleton className="h-6" />
                  </td>
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-16 text-center text-muted">
                  {Object.keys(params).length || errorsOnly ? "No calls match these filters." : "No calls yet. Send one through tollgate and it shows up here."}
                </td>
              </tr>
            ) : (
              rows.map((c) => {
                const promptTokens = c.usage.input + c.usage.cacheRead + c.usage.cacheWrite5m + c.usage.cacheWrite1h;
                const isOpen = open === c.id;
                return (
                  <Fragment key={c.id}>
                    <tr
                      className={cn("cursor-pointer border-t border-line/70 transition-colors hover:bg-raised/50", fresh.includes(c) && "animate-[arrive_1.4s_ease-out]")}
                      onClick={() => setOpen(isOpen ? null : c.id)}
                    >
                      <td className="pl-3">
                        <button type="button" aria-expanded={isOpen} aria-label={isOpen ? "Hide details" : "Show details"} className="grid size-6 place-items-center rounded text-faint hover:text-fg">
                          <ChevronRight className={cn("size-4 transition-transform duration-150", isOpen && "rotate-90")} aria-hidden />
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted tabular-nums">{relativeTime(c.at)}</td>
                      <td className="max-w-48 truncate px-3 py-2.5">
                        {c.feature ?? <span className="italic text-faint">untagged</span>}
                        {c.user && <span className="text-faint"> · {c.user}</span>}
                      </td>
                      <td className="max-w-56 truncate px-3 py-2.5 font-mono text-[13px]">{c.model ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[13px] tabular-nums">
                        {count(promptTokens)} <span className="text-faint">/</span> {count(c.usage.output)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[13px] tabular-nums">
                        {c.cacheHit ? (
                          <span className="inline-flex items-center gap-1 text-ok">
                            <Zap className="size-3" aria-hidden />
                            cached
                          </span>
                        ) : (
                          usd(c.cost, { precise: true })
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-muted tabular-nums">{duration(c.latencyMs)}</td>
                      <td className="px-3 py-2.5">
                        <StatusBadge status={c.status} />
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-raised/40">
                        <td />
                        <td colSpan={7} className="px-3 pb-4 pt-1">
                          <CallDetail call={c} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: number }) {
  const label = status === 429 ? "429 budget" : String(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-xs",
        status < 400 ? "bg-ok/10 text-ok" : status === 429 ? "bg-warn/10 text-warn" : "bg-danger/10 text-danger",
      )}
    >
      <span className={cn("size-1.5 rounded-full", status < 400 ? "bg-ok" : status === 429 ? "bg-warn" : "bg-danger")} aria-hidden />
      {label}
    </span>
  );
}

function CallDetail({ call: c }: { call: Call }) {
  const rows: [string, string][] = [
    ["Endpoint", `${c.provider} ${c.endpoint}`],
    ["Input", count(c.usage.input)],
    ["Cache reads", count(c.usage.cacheRead)],
    ["Cache writes", count(c.usage.cacheWrite5m + c.usage.cacheWrite1h)],
    ["Output", count(c.usage.output)],
    ["Streamed", c.stream ? "yes" : "no"],
    ["Call id", c.id],
  ];
  if (c.cacheHit) rows.splice(1, 0, ["Saved", usd(c.saved, { precise: true })]);
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      {c.error && (
        <p role="alert" className="mb-3 text-sm text-danger">
          {c.error}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
        {rows.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-faint">{k}</dt>
            <dd className="mt-0.5 truncate font-mono text-fg tabular-nums" title={v}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
