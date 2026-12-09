import { Dialog } from "@base-ui/react/dialog";
import { KeyRound, Plus, TriangleAlert } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, type NewKey } from "../lib/api";
import { cn } from "../lib/cn";
import { relativeTime, ttl, usd } from "../lib/format";
import type { VirtualKey } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { CopyButton } from "../ui/CopyButton";
import { Skeleton } from "../ui/Skeleton";
import { notify } from "../ui/toast";

const field = "h-9 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none transition-colors focus:border-accent";

export function BudgetMeter({ spent, limit, period }: { spent: number; limit: number | null; period: string }) {
  if (limit == null) return <span className="text-sm text-faint">No budget</span>;
  const share = Math.min(1, spent / limit);
  const tone = share >= 1 ? "bg-danger" : share >= 0.8 ? "bg-warn" : "bg-series";
  return (
    <div className="min-w-40">
      <div className="flex justify-between gap-3 font-mono text-[13px] tabular-nums">
        <span>{usd(spent)}</span>
        <span className="text-faint">
          of {usd(limit)}/{period === "day" ? "day" : "mo"}
        </span>
      </div>
      <div
        className="mt-1.5 h-1.5 rounded-full bg-raised"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={spent}
        aria-label={`${usd(spent)} of ${usd(limit)} used`}
      >
        <div className={cn("h-full rounded-full", tone)} style={{ width: `${Math.max(share * 100, spent > 0 ? 2 : 0)}%` }} />
      </div>
      {share >= 1 && <p className="mt-1 text-xs text-danger">Used up: new calls get a 429</p>}
    </div>
  );
}

/** One bar per day, scaled to the key's own busiest day. Today is the last bar. */
export function SpendBars({ daily }: { daily: number[] }) {
  const total = daily.reduce((a, b) => a + b, 0);
  if (total === 0) return <span className="text-sm text-faint">No spend</span>;
  const max = Math.max(...daily);
  const w = 6;
  const gap = 2;
  const h = 24;
  return (
    <div className="flex items-end gap-2.5">
      <svg width={daily.length * (w + gap) - gap} height={h} role="img" aria-label={`${usd(total)} over the last ${daily.length} days`}>
        {daily.map((d, i) => {
          const bh = d > 0 ? Math.max(2, (d / max) * h) : 1;
          return (
            <rect key={i} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={1} className={d > 0 ? "fill-series" : "fill-line"}>
              <title>{`${daily.length - 1 - i === 0 ? "Today" : `${daily.length - 1 - i}d ago`}: ${usd(d)}`}</title>
            </rect>
          );
        })}
      </svg>
      <span className="font-mono text-[13px] tabular-nums text-muted">{usd(total)}</span>
    </div>
  );
}

export function Keys() {
  const [keys, setKeys] = useState<VirtualKey[] | null>(null);
  const load = () => void api.keys().then(setKeys);
  useEffect(load, []);

  const revoke = async (k: VirtualKey) => {
    await api.revokeKey(k.id);
    notify("Key revoked", `${k.name} stops working immediately.`);
    load();
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Keys</h1>
          <p className="mt-1 max-w-xl text-sm text-muted text-pretty">
            A tollgate key stands in for a provider key. Your app never sees the real one, and each key can have its own budget and cache.
          </p>
        </div>
        <CreateKeyDialog onCreated={load} />
      </div>

      <div className="mt-6 overflow-x-auto rounded-xl border border-line bg-surface">
        {keys === null ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : keys.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <KeyRound className="mx-auto size-6 text-faint" aria-hidden />
            <p className="mt-3 font-medium">No keys yet</p>
            <p className="mt-1 text-sm text-muted">Create one per app or environment, so each gets its own budget.</p>
          </div>
        ) : (
          <table className="w-full min-w-[860px] text-sm">
            <thead className="border-b border-line text-left text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Provider</th>
                <th className="px-4 py-2.5 font-medium">Budget</th>
                <th className="px-4 py-2.5 font-medium">Last 14 days</th>
                <th className="px-4 py-2.5 font-medium">Cache</th>
                <th className="px-4 py-2.5 font-medium">Last used</th>
                <th className="w-36" />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} className={cn("border-t border-line/70", k.revokedAt && "opacity-50")}>
                  <td className="px-4 py-3">
                    <p className="font-medium">{k.name}</p>
                    <p className="font-mono text-xs text-faint">{k.preview}</p>
                  </td>
                  <td className="px-4 py-3">{k.provider === "openai" ? "OpenAI" : "Anthropic"}</td>
                  <td className="px-4 py-3">
                    <BudgetMeter spent={k.spentThisPeriod} limit={k.budgetUsd} period={k.budgetPeriod} />
                  </td>
                  <td className="px-4 py-3">
                    <SpendBars daily={k.daily} />
                  </td>
                  <td className="px-4 py-3 text-muted">{ttl(k.cacheTtl)}</td>
                  <td className="px-4 py-3 text-muted">{k.revokedAt ? "revoked" : k.lastUsedAt ? relativeTime(k.lastUsedAt) : "never"}</td>
                  <td className="whitespace-nowrap px-2 py-3">
                    {!k.revokedAt && <EditKeyDialog k={k} onSaved={load} />}
                    {!k.revokedAt && (
                      <ConfirmDialog
                        trigger={
                          <Button size="sm" variant="ghost" className="hover:text-danger">
                            Revoke
                          </Button>
                        }
                        title={`Revoke “${k.name}”?`}
                        description="Calls using this key start failing right away. The call history stays. This can't be undone; you'd create a new key."
                        confirmLabel="Revoke key"
                        onConfirm={() => void revoke(k)}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function EditKeyDialog({ k, onSaved }: { k: VirtualKey; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(k.name);
  const [budget, setBudget] = useState(k.budgetUsd == null ? "" : String(k.budgetUsd));
  const [period, setPeriod] = useState(k.budgetPeriod);
  const [cacheTtl, setCacheTtl] = useState(k.cacheTtl);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      // An empty budget removes the limit.
      await api.updateKey(k.id, { name: name.trim(), budgetUsd: budget.trim() ? Number(budget) : null, budgetPeriod: period, cacheTtl });
      notify("Key updated", name.trim());
      setOpen(false);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setName(k.name);
          setBudget(k.budgetUsd == null ? "" : String(k.budgetUsd));
          setPeriod(k.budgetPeriod);
          setCacheTtl(k.cacheTtl);
          setError(null);
        }
      }}
    >
      <Dialog.Trigger render={<Button size="sm" variant="ghost">Edit</Button>} />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40 transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(94vw,28rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-line bg-surface shadow-xl transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
          <form onSubmit={submit}>
            <div className="border-b border-line p-6 pb-4">
              <Dialog.Title className="text-base font-semibold">Edit key</Dialog.Title>
              <Dialog.Description className="mt-1 font-mono text-xs text-faint">{k.preview}</Dialog.Description>
            </div>
            <div className="grid grid-cols-2 gap-4 p-6">
              <label className="col-span-2 text-xs font-medium text-muted">
                Name
                <input className={cn(field, "mt-1.5")} value={name} onChange={(e) => setName(e.target.value)} required />
              </label>
              <label className="text-xs font-medium text-muted">
                Budget (USD)
                <input type="number" min="0.01" step="0.01" inputMode="decimal" className={cn(field, "mt-1.5 font-mono")} value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="no limit" />
              </label>
              <label className="text-xs font-medium text-muted">
                per
                <select className={cn(field, "mt-1.5")} value={period} onChange={(e) => setPeriod(e.target.value as VirtualKey["budgetPeriod"])}>
                  <option value="month">month</option>
                  <option value="day">day</option>
                </select>
              </label>
              <label className="col-span-2 text-xs font-medium text-muted">
                Cache identical requests
                <select className={cn(field, "mt-1.5")} value={cacheTtl} onChange={(e) => setCacheTtl(Number(e.target.value))}>
                  {[...new Set([0, 300, 3600, 86400, cacheTtl])].map((s) => (
                    <option key={s} value={s}>
                      {s === 0 ? "Off" : `for ${ttl(s)}`}
                    </option>
                  ))}
                </select>
              </label>
              {error && (
                <p role="alert" className="col-span-2 text-sm text-danger">
                  {error}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
              <Dialog.Close render={<Button variant="ghost">Cancel</Button>} />
              <Button variant="primary" type="submit">
                Save
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const EMPTY: NewKey ={ name: "", provider: "openai", upstreamKey: "", budgetUsd: null, budgetPeriod: "month", cacheTtl: 0 };

function CreateKeyDialog({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<NewKey>(EMPTY);
  const [budget, setBudget] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const set = <K extends keyof NewKey>(k: K, v: NewKey[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.createKey({ ...draft, budgetUsd: budget.trim() ? Number(budget) : null });
      setSecret(res.secret);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setDraft(EMPTY);
          setBudget("");
          setSecret(null);
          setError(null);
        }
      }}
    >
      <Dialog.Trigger
        render={
          <Button variant="primary">
            <Plus className="size-4" aria-hidden />
            New key
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40 transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[92dvh] w-[min(94vw,30rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-line bg-surface shadow-xl transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
          {secret ? (
            <div className="p-6">
              <Dialog.Title className="text-base font-semibold">Your new key</Dialog.Title>
              <p className="mt-3 flex gap-2 rounded-lg border border-warn/30 bg-warn/10 p-3 text-sm text-warn">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                Copy it now. tollgate only stores a hash, so it can't show this again.
              </p>
              <div className="mt-4 flex items-center gap-2 rounded-lg border border-line bg-bg py-1 pl-3 pr-1">
                <code className="min-w-0 flex-1 break-all font-mono text-sm">{secret}</code>
                <CopyButton text={secret} label="Copy key" showLabel />
              </div>
              <div className="mt-6 flex justify-end">
                <Dialog.Close render={<Button variant="primary">Done</Button>} />
              </div>
            </div>
          ) : (
            <form onSubmit={submit}>
              <div className="border-b border-line p-6 pb-4">
                <Dialog.Title className="text-base font-semibold">New tollgate key</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted">The provider key is encrypted at rest and never shown again.</Dialog.Description>
              </div>
              <div className="grid grid-cols-2 gap-4 p-6">
                <label className="col-span-2 text-xs font-medium text-muted">
                  Name
                  <input className={cn(field, "mt-1.5")} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="web app (production)" required />
                </label>
                <fieldset className="col-span-2">
                  <legend className="text-xs font-medium text-muted">Provider</legend>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    {(["openai", "anthropic"] as const).map((p) => (
                      <label
                        key={p}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm capitalize transition-colors",
                          draft.provider === p ? "border-accent bg-accent/5" : "border-line hover:border-line-strong",
                        )}
                      >
                        <input type="radio" name="provider" value={p} checked={draft.provider === p} onChange={() => set("provider", p)} className="accent-[var(--color-accent)]" />
                        {p === "openai" ? "OpenAI" : "Anthropic"}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="col-span-2 text-xs font-medium text-muted">
                  {draft.provider === "openai" ? "OpenAI" : "Anthropic"} API key
                  <input
                    type="password"
                    autoComplete="off"
                    className={cn(field, "mt-1.5 font-mono")}
                    value={draft.upstreamKey}
                    onChange={(e) => set("upstreamKey", e.target.value)}
                    placeholder={draft.provider === "openai" ? "sk-proj-…" : "sk-ant-…"}
                    required
                  />
                </label>
                <label className="text-xs font-medium text-muted">
                  Budget (USD, optional)
                  <input type="number" min="0.01" step="0.01" inputMode="decimal" className={cn(field, "mt-1.5 font-mono")} value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="no limit" />
                </label>
                <label className="text-xs font-medium text-muted">
                  per
                  <select className={cn(field, "mt-1.5")} value={draft.budgetPeriod} onChange={(e) => set("budgetPeriod", e.target.value as NewKey["budgetPeriod"])}>
                    <option value="month">month</option>
                    <option value="day">day</option>
                  </select>
                </label>
                <label className="col-span-2 text-xs font-medium text-muted">
                  Cache identical requests
                  <select className={cn(field, "mt-1.5")} value={draft.cacheTtl} onChange={(e) => set("cacheTtl", Number(e.target.value))}>
                    <option value={0}>Off</option>
                    <option value={300}>for 5 minutes</option>
                    <option value={3600}>for 1 hour</option>
                    <option value={86400}>for 1 day</option>
                  </select>
                  <span className="mt-1 block font-normal text-faint">Only non-streamed requests with exactly the same body. Good for classifiers and lookups, not chat.</span>
                </label>
                {error && (
                  <p role="alert" className="col-span-2 text-sm text-danger">
                    {error}
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
                <Dialog.Close render={<Button variant="ghost">Cancel</Button>} />
                <Button variant="primary" type="submit">
                  Create key
                </Button>
              </div>
            </form>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
