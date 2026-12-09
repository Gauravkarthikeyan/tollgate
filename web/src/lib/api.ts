import type { BudgetAlert, Call, Period, PriceCatalog, Provider, Summary, TagBudget, VirtualKey } from "./types";

const TOKEN_KEY = "tollgate:admin-token";
export class AuthError extends Error {}

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* private mode: lasts for this page only */
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (res.status === 401) throw new AuthError("This tollgate is protected. Enter its admin token.");
  if (res.status === 204) return undefined as T;
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

const body = (b: unknown) => ({ body: JSON.stringify(b) });

export interface NewKey {
  name: string;
  provider: Provider;
  upstreamKey: string;
  budgetUsd: number | null;
  budgetPeriod: Period;
  cacheTtl: number;
}

export const api = {
  summary: (days: number) => call<Summary>(`/summary?days=${days}`),
  calls: (filter: Record<string, string> = {}) => call<Call[]>(`/calls?${new URLSearchParams({ limit: "200", ...filter })}`),
  keys: () => call<VirtualKey[]>("/keys"),
  createKey: (k: NewKey) => call<{ key: VirtualKey; secret: string }>("/keys", { method: "POST", ...body(k) }),
  updateKey: (id: string, patch: Partial<NewKey>) => call<VirtualKey>(`/keys/${id}`, { method: "PATCH", ...body(patch) }),
  revokeKey: (id: string) => call<void>(`/keys/${id}`, { method: "DELETE" }),
  budgets: () => call<TagBudget[]>("/budgets"),
  setBudget: (b: Omit<TagBudget, "id" | "spent">) => call<TagBudget>("/budgets", { method: "POST", ...body(b) }),
  deleteBudget: (id: string) => call<void>(`/budgets/${id}`, { method: "DELETE" }),
  alerts: () => call<{ configured: boolean; alerts: BudgetAlert[] }>("/alerts"),
  priceCatalog: () => call<PriceCatalog>("/prices/catalog"),
  testAlert: () => call<{ ok: boolean; error: string | null }>("/alerts/test", { method: "POST" }),
  /** A download link; the token rides in the query string because a plain link can't send headers. */
  callsCsvUrl: (filter: Record<string, string> = {}) => {
    const t = getToken();
    return `/api/calls.csv?${new URLSearchParams({ ...filter, ...(t ? { token: t } : {}) })}`;
  },
  streamUrl: () => {
    const t = getToken();
    return `/api/stream${t ? `?token=${encodeURIComponent(t)}` : ""}`;
  },
};
