import { useSyncExternalStore } from "react";

export const PAGES = ["overview", "calls", "keys", "budgets", "prices", "setup"] as const;
export type Page = (typeof PAGES)[number];

export function parsePage(path: string): Page {
  const page = path.replace(/^\/|\/$/g, "") as Page;
  return PAGES.includes(page) ? page : "overview";
}

export function pagePath(page: Page): string {
  return page === "overview" ? "/" : `/${page}`;
}

const listeners = new Set<() => void>();
window.addEventListener("popstate", () => listeners.forEach((l) => l()));

export function navigate(page: Page): void {
  const path = pagePath(page);
  if (path === window.location.pathname) return;
  history.pushState(null, "", path);
  listeners.forEach((l) => l());
}

export function usePage(): Page {
  const path = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => window.location.pathname,
  );
  return parsePage(path);
}
