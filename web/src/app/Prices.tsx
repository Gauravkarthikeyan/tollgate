import { ExternalLink, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { count, usd } from "../lib/format";
import type { CatalogModel, PriceCatalog, Provider } from "../lib/types";
import { Skeleton } from "../ui/Skeleton";

const PROVIDER_NAME: Record<Provider, string> = { anthropic: "Anthropic", openai: "OpenAI" };

/** Per-million rates: "$3", "$4.50" or "$0.075". */
export function rate(n: number | undefined): string {
  if (n == null) return "–";
  const whole = Number.isInteger(n);
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 3 })}`;
}

export function Prices() {
  const [catalog, setCatalog] = useState<PriceCatalog | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => void api.priceCatalog().then(setCatalog), []);

  // Models actually used first (by spend), then the rest by provider and name.
  const models = [...(catalog?.models ?? [])].sort(
    (a, b) =>
      b.usage30d.spend - a.usage30d.spend ||
      b.usage30d.calls - a.usage30d.calls ||
      a.provider.localeCompare(b.provider) ||
      a.id.localeCompare(b.id),
  );
  const usedCount = models.filter((m) => m.usage30d.calls > 0).length;
  // With no traffic yet, the whole table is the interesting part.
  const shown = showAll || usedCount === 0 ? models : models.slice(0, usedCount);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 md:px-8">
      <h1 className="text-2xl font-semibold">Prices</h1>
      <p className="mt-1 max-w-2xl text-sm text-muted text-pretty">
        Every cost on this dashboard comes from these rates, in dollars per million tokens. They're copied from the providers' pricing
        pages by hand, so check the date before trusting one. Override any of them with <code className="font-mono text-[13px]">TOLLGATE_PRICES</code>.
      </p>

      {catalog === null ? (
        <div className="mt-6 space-y-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-64" />
        </div>
      ) : (
        <>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {(Object.keys(catalog.sources) as Provider[]).map((p) => {
              const s = catalog.sources[p];
              return (
                <a
                  key={p}
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group rounded-xl border border-line bg-surface p-4 transition-colors hover:border-accent/60"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{PROVIDER_NAME[p]}</span>
                    <span className="font-mono text-xs text-muted">as of {s.asOf}</span>
                  </div>
                  <p className="mt-1 text-sm text-muted text-pretty">{s.note}</p>
                  <p className="mt-2 inline-flex items-center gap-1 text-xs text-accent group-hover:underline">
                    {new URL(s.url).host}
                    <ExternalLink className="size-3" aria-hidden />
                  </p>
                </a>
              );
            })}
          </div>

          {catalog.unpriced.length > 0 && (
            <div role="status" className="mt-4 rounded-xl border border-warn/50 bg-warn/10 p-4">
              <p className="flex items-center gap-2 font-medium">
                <TriangleAlert className="size-4 text-warn" aria-hidden />
                {catalog.unpriced.length === 1 ? "1 model has" : `${catalog.unpriced.length} models have`} no price
              </p>
              <p className="mt-1 text-sm text-muted text-pretty">
                Calls to these count as “unpriced”: they don't add to any budget. Add them to your prices file.
              </p>
              <ul className="mt-3 flex flex-wrap gap-2">
                {catalog.unpriced.map((u) => (
                  <li key={u.model} className="rounded-md border border-line bg-surface px-2 py-1 font-mono text-[13px]">
                    {u.model} <span className="text-faint">· {count(u.calls)} calls</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-6 overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-line text-left text-xs text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Model</th>
                  <th className="px-4 py-2.5 text-right font-medium">Input</th>
                  <th className="px-4 py-2.5 text-right font-medium">Cached input</th>
                  <th className="px-4 py-2.5 text-right font-medium">Output</th>
                  <th className="px-4 py-2.5 font-medium">Long context</th>
                  <th className="px-4 py-2.5 text-right font-medium">Last 30 days</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[13px] tabular-nums">
                {shown.map((m) => (
                  <ModelRow key={m.id} m={m} />
                ))}
              </tbody>
            </table>
            {usedCount > 0 && models.length > usedCount && (
              <button
                type="button"
                onClick={() => setShowAll((v) => !v)}
                aria-expanded={showAll}
                className="w-full border-t border-line px-4 py-2.5 text-left text-sm text-muted transition-colors hover:bg-raised/60 hover:text-fg"
              >
                {showAll ? "Hide unused models" : `Show ${models.length - usedCount} more models you haven't used in 30 days`}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function ModelRow({ m }: { m: CatalogModel }) {
  const used = m.usage30d.calls > 0;
  return (
    <tr className="border-t border-line/70">
      <td className="px-4 py-2.5">
        <span className={cn(!used && "text-muted")}>{m.id}</span>
        <span className="ml-2 font-sans text-xs text-faint">{PROVIDER_NAME[m.provider]}</span>
        {m.overridden && <span className="ml-2 rounded bg-raised px-1.5 py-0.5 font-sans text-xs text-accent">your price</span>}
      </td>
      <td className="px-4 py-2.5 text-right">{rate(m.input)}</td>
      <td className="px-4 py-2.5 text-right text-muted">{rate(m.cacheRead)}</td>
      <td className="px-4 py-2.5 text-right">{rate(m.output)}</td>
      <td className="px-4 py-2.5 text-muted">
        {m.long && m.longAbove ? `${rate(m.long.input)} / ${rate(m.long.output)} over ${count(m.longAbove)}` : "–"}
      </td>
      <td className="px-4 py-2.5 text-right">
        {used ? (
          <>
            {usd(m.usage30d.spend)} <span className="text-faint">· {count(m.usage30d.calls)}</span>
          </>
        ) : (
          <span className="text-faint">unused</span>
        )}
      </td>
    </tr>
  );
}
