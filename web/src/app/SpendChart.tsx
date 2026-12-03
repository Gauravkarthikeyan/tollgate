import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { count, shortDate, usd } from "../lib/format";
import type { Summary } from "../lib/types";

type Day = Summary["daily"][number];

/** Round axis maxima: 1, 2, 2.5, 5 × 10^n, so gridlines land on readable values. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 2.5, 5, 10]) if (max <= step * exp) return step * exp;
  return 10 * exp;
}

/** A column with a 4px rounded data end and a square foot on the baseline. */
function barPath(x: number, y: number, w: number, base: number): string {
  const r = Math.min(4, w / 2, base - y);
  if (r <= 0) return `M${x},${base}V${y}H${x + w}V${base}Z`;
  return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`;
}

const PAD = { top: 12, right: 8, bottom: 26, left: 52 };

export function SpendChart({ daily, height = 220 }: { daily: Day[]; height?: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = niceMax(Math.max(...daily.map((d) => d.spend), 0));
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const band = plotW / Math.max(1, daily.length);
  const barW = Math.min(24, Math.max(2, band - 2)); // 2px surface gap between bars
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const base = PAD.top + plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.ceil(daily.length / Math.max(2, Math.floor(plotW / 64)));
  const h = hover === null ? null : daily[hover];

  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="text-sm font-medium">Spend per day</h2>
        <button type="button" onClick={() => setAsTable((t) => !t)} className="text-xs text-muted underline-offset-4 hover:text-fg hover:underline">
          {asTable ? "Show chart" : "Show as table"}
        </button>
      </div>

      {asTable ? (
        <div className="max-h-64 overflow-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-raised text-left text-xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Day (UTC)</th>
                <th className="px-3 py-2 text-right font-medium">Spend</th>
                <th className="px-3 py-2 text-right font-medium">Calls</th>
                <th className="px-3 py-2 text-right font-medium">Saved by cache</th>
              </tr>
            </thead>
            <tbody className="font-mono text-[13px] tabular-nums">
              {[...daily].reverse().map((d) => (
                <tr key={d.day} className="border-t border-line">
                  <td className="px-3 py-1.5 font-sans">{shortDate(d.day)}</td>
                  <td className="px-3 py-1.5 text-right">{usd(d.spend)}</td>
                  <td className="px-3 py-1.5 text-right">{count(d.calls)}</td>
                  <td className="px-3 py-1.5 text-right">{usd(d.saved)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={wrap} className="relative">
          <svg width={width} height={height} role="img" aria-label={`Daily spend over ${daily.length} days, peaking at ${usd(Math.max(...daily.map((d) => d.spend), 0))}`} className="block">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? "stroke-line-strong" : "stroke-line"} strokeDasharray={t === 0 ? undefined : "2 4"} />
                <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" className="fill-faint font-mono text-[11px]">
                  {usd(t)}
                </text>
              </g>
            ))}
            {daily.map((d, i) => {
              const x = PAD.left + i * band + (band - barW) / 2;
              return (
                <g key={d.day}>
                  {d.spend > 0 && <path d={barPath(x, Math.min(y(d.spend), base - 1), barW, base)} className={cn("fill-series transition-opacity duration-150", hover !== null && hover !== i && "opacity-40")} />}
                  {i % labelEvery === 0 && (
                    <text x={x + barW / 2} y={height - 8} textAnchor="middle" className="fill-faint text-[11px]">
                      {shortDate(d.day)}
                    </text>
                  )}
                  {/* The hit target is the whole column, not just the bar. */}
                  <rect
                    x={PAD.left + i * band}
                    y={PAD.top}
                    width={band}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHover(i)}
                    onMouseLeave={() => setHover(null)}
                  />
                </g>
              );
            })}
          </svg>
          {h && hover !== null && (
            <div
              role="tooltip"
              className="pointer-events-none absolute z-10 w-44 rounded-lg border border-line bg-surface p-3 text-xs shadow-lg"
              style={{
                left: Math.min(Math.max(0, PAD.left + hover * band + band / 2 - 88), width - 176),
                top: Math.max(0, y(h.spend) - 96),
              }}
            >
              <p className="font-medium">{shortDate(h.day)}</p>
              <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 tabular-nums">
                <dt className="text-muted">Spend</dt>
                <dd className="text-right font-mono">{usd(h.spend)}</dd>
                <dt className="text-muted">Calls</dt>
                <dd className="text-right font-mono">{count(h.calls)}</dd>
                <dt className="text-muted">Saved</dt>
                <dd className="text-right font-mono">{usd(h.saved)}</dd>
              </dl>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
