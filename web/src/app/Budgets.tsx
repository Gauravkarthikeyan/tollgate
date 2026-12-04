import { Tags, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import type { Period, TagBudget } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Skeleton } from "../ui/Skeleton";
import { notify } from "../ui/toast";
import { BudgetMeter } from "./Keys";

const field = "h-9 rounded-md border border-line bg-bg px-3 text-sm outline-none transition-colors focus:border-accent";

export function Budgets() {
  const [budgets, setBudgets] = useState<TagBudget[] | null>(null);
  const [seen, setSeen] = useState<{ feature: string[]; user: string[] }>({ feature: [], user: [] });
  const load = () => void api.budgets().then(setBudgets);

  useEffect(() => {
    load();
    // Suggest the feature and user names that actually appear in traffic.
    void api.summary(30).then((s) =>
      setSeen({
        feature: s.byFeature.flatMap((b) => (b.name ? [b.name] : [])),
        user: s.byUser.flatMap((b) => (b.name ? [b.name] : [])),
      }),
    );
  }, []);

  const remove = async (b: TagBudget) => {
    await api.deleteBudget(b.id);
    notify("Budget removed", `${b.scope} “${b.value}” has no limit now.`);
    load();
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 md:px-8">
      <h1 className="text-2xl font-semibold">Budgets</h1>
      <p className="mt-1 max-w-2xl text-sm text-muted text-pretty">
        Cap what one feature or one customer can spend, whichever key their calls use. Once a budget is used up, new calls with that tag get a 429 before
        anything reaches the provider. The call that crosses the line still finishes, because its cost is only known afterwards.
      </p>

      <AddBudget seen={seen} onAdded={load} />

      <div className="mt-6 overflow-x-auto rounded-xl border border-line bg-surface">
        {budgets === null ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : budgets.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <Tags className="mx-auto size-6 text-faint" aria-hidden />
            <p className="mt-3 font-medium">No budgets yet</p>
            <p className="mt-1 text-sm text-muted">Add one above, for example a daily cap per customer on your most expensive feature.</p>
          </div>
        ) : (
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-b border-line text-left text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Applies to</th>
                <th className="px-4 py-2.5 font-medium">Spent this period</th>
                <th className="w-14" />
              </tr>
            </thead>
            <tbody>
              {budgets.map((b) => (
                <tr key={b.id} className="border-t border-line/70">
                  <td className="px-4 py-3">
                    <span className="mr-2 rounded bg-raised px-1.5 py-0.5 text-xs text-muted">{b.scope}</span>
                    <span className="font-mono text-[13px]">{b.value}</span>
                  </td>
                  <td className="px-4 py-3">
                    <BudgetMeter spent={b.spent} limit={b.amountUsd} period={b.period} />
                  </td>
                  <td className="px-2 py-3">
                    <ConfirmDialog
                      trigger={
                        <Button size="sm" variant="ghost" aria-label={`Remove the budget for ${b.value}`} className="hover:text-danger">
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      }
                      title={`Remove the budget for “${b.value}”?`}
                      description="Calls with this tag will no longer be capped. Their history stays."
                      confirmLabel="Remove budget"
                      onConfirm={() => void remove(b)}
                    />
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

function AddBudget({ seen, onAdded }: { seen: { feature: string[]; user: string[] }; onAdded: () => void }) {
  const [scope, setScope] = useState<"feature" | "user">("feature");
  const [value, setValue] = useState("");
  const [amount, setAmount] = useState("");
  const [period, setPeriod] = useState<Period>("month");
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const b = await api.setBudget({ scope, value: value.trim(), amountUsd: Number(amount), period });
      notify("Budget saved", `${b.scope} “${b.value}”: $${b.amountUsd.toFixed(2)} per ${b.period}.`);
      setValue("");
      setAmount("");
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <form onSubmit={submit} className="mt-6 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-medium text-muted">
          Applies to
          <select className={cn(field, "mt-1.5 block")} value={scope} onChange={(e) => setScope(e.target.value as "feature" | "user")}>
            <option value="feature">feature</option>
            <option value="user">user</option>
          </select>
        </label>
        <label className="min-w-48 flex-1 text-xs font-medium text-muted">
          {scope === "feature" ? "Feature (x-tollgate-feature)" : "User (x-tollgate-user)"}
          <input
            list={`seen-${scope}`}
            className={cn(field, "mt-1.5 block w-full font-mono")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={scope === "feature" ? "summaries" : "acme-corp"}
            required
          />
          <datalist id={`seen-${scope}`}>
            {seen[scope].map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        </label>
        <label className="w-32 text-xs font-medium text-muted">
          Budget (USD)
          <input type="number" min="0.01" step="0.01" inputMode="decimal" className={cn(field, "mt-1.5 block w-full font-mono")} value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </label>
        <label className="text-xs font-medium text-muted">
          per
          <select className={cn(field, "mt-1.5 block")} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            <option value="month">month</option>
            <option value="day">day</option>
          </select>
        </label>
        <Button variant="primary" type="submit">
          Save budget
        </Button>
      </div>
      <p className="mt-2 text-xs text-faint">Saving a budget for a tag that already has one replaces it.</p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
