import { Toast } from "@base-ui/react/toast";
import { BookOpen, CircleDollarSign, Gauge, KeyRound, LayoutDashboard, ListTree } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { AuthError, api, setToken } from "../lib/api";
import { cn } from "../lib/cn";
import { navigate, usePage, type Page } from "../lib/router";
import type { Call } from "../lib/types";
import { Button } from "../ui/Button";
import { Toasts, toastManager } from "../ui/toast";
import { Budgets } from "./Budgets";
import { Calls } from "./Calls";
import { Keys } from "./Keys";
import { Overview } from "./Overview";
import { Prices } from "./Prices";
import { Setup } from "./Setup";

const NAV: { page: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { page: "overview", label: "Overview", icon: LayoutDashboard },
  { page: "calls", label: "Calls", icon: ListTree },
  { page: "keys", label: "Keys", icon: KeyRound },
  { page: "budgets", label: "Budgets", icon: Gauge },
  { page: "prices", label: "Prices", icon: CircleDollarSign },
  { page: "setup", label: "Setup", icon: BookOpen },
];

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 text-[15px] font-semibold">
      <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-accent" />
        <path d="M8 25V9M24 25V9M8 13h16" className="stroke-accent-fg" strokeWidth="3" strokeLinecap="round" />
        <path d="M8 19h16" className="stroke-accent-fg" strokeWidth="3" strokeLinecap="round" opacity=".5" />
      </svg>
      tollgate
    </span>
  );
}

export function App() {
  const page = usePage();
  const [auth, setAuth] = useState<"checking" | "ok" | "needed" | "wrong">("checking");
  const [live, setLive] = useState<Call[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  const check = () =>
    api
      .summary(1)
      .then(() => setAuth("ok"))
      .catch((e) => setAuth((a) => (e instanceof AuthError ? (a === "checking" ? "needed" : "wrong") : "ok")));
  useEffect(() => void check(), []);

  // One live feed for the whole app: Calls shows the calls, Overview refreshes its totals.
  useEffect(() => {
    if (auth !== "ok") return;
    const es = new EventSource(api.streamUrl());
    let pending: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener("call", (e) => {
      const call = JSON.parse((e as MessageEvent<string>).data) as Call;
      setLive((l) => [call, ...l].slice(0, 200));
      clearTimeout(pending);
      pending = setTimeout(() => setRefreshKey((k) => k + 1), 600);
    });
    return () => {
      clearTimeout(pending);
      es.close();
    };
  }, [auth]);

  if (auth === "needed" || auth === "wrong") return <TokenGate wrong={auth === "wrong"} onSubmit={() => void check()} />;

  return (
    <Toast.Provider toastManager={toastManager}>
      <div className="flex min-h-dvh flex-col md:flex-row">
        <nav aria-label="Main" className="sticky top-0 z-30 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-surface px-3 py-2 md:h-dvh md:w-56 md:flex-col md:items-stretch md:border-b-0 md:border-r md:px-3 md:py-4">
          <button type="button" onClick={() => navigate("overview")} className="mr-3 shrink-0 rounded px-1 md:mb-6 md:mr-0 md:px-2" aria-label="tollgate overview">
            <Logo />
          </button>
          {NAV.map(({ page: p, label, icon: Icon }) => (
            <button
              key={p}
              type="button"
              onClick={() => navigate(p)}
              aria-current={page === p ? "page" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors duration-150 md:py-2",
                page === p ? "bg-raised font-medium text-fg" : "text-muted hover:bg-raised/60 hover:text-fg",
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </button>
          ))}
        </nav>
        <main className="min-w-0 flex-1">
          {page === "calls" ? (
            <Calls live={live} />
          ) : page === "keys" ? (
            <Keys />
          ) : page === "budgets" ? (
            <Budgets />
          ) : page === "prices" ? (
            <Prices />
          ) : page === "setup" ? (
            <Setup />
          ) : (
            <Overview refreshKey={refreshKey} />
          )}
        </main>
      </div>
      <Toasts />
    </Toast.Provider>
  );
}

function TokenGate({ wrong, onSubmit }: { wrong: boolean; onSubmit: () => void }) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setToken(value.trim());
    onSubmit();
  };
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-line bg-surface p-6">
        <Logo />
        <h1 className="mt-6 text-lg font-semibold">Admin token</h1>
        <p className="mt-1 text-sm text-muted text-pretty">This tollgate was started with TOLLGATE_ADMIN_TOKEN. Enter it to see the dashboard.</p>
        <input
          type="password"
          autoFocus
          aria-label="Admin token"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="mt-5 h-9 w-full rounded-md border border-line bg-bg px-3 font-mono text-sm outline-none focus:border-accent"
        />
        {wrong && (
          <p role="alert" className="mt-2 text-sm text-danger">
            That token didn't work.
          </p>
        )}
        <Button variant="primary" type="submit" className="mt-5 w-full" disabled={!value.trim()}>
          Open dashboard
        </Button>
      </form>
    </main>
  );
}
