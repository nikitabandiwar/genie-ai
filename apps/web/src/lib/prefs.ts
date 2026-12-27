import { useSyncExternalStore } from "react";

/**
 * App-wide view toggles, kept in this browser: theme, VEG and Healthy mode. They apply on every
 * page and are sent to Genie with each message, so Genie follows the same view.
 */
export interface Prefs {
  theme: "light" | "dark";
  veg: boolean;
  healthy: boolean;
}

const KEY = "twiggy.prefs";

function initial(): Prefs {
  const dark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
  const base: Prefs = { theme: dark ? "dark" : "light", veg: false, healthy: false };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>;
    return {
      theme: saved.theme === "dark" || saved.theme === "light" ? saved.theme : base.theme,
      veg: saved.veg === true,
      healthy: saved.healthy === true,
    };
  } catch {
    return base;
  }
}

let state: Prefs = initial();
const listeners = new Set<() => void>();

function apply() {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.style.colorScheme = state.theme;
  }
}
apply();

export function setPrefs(patch: Partial<Prefs>) {
  state = { ...state, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode: keep in memory */
  }
  apply();
  listeners.forEach((l) => l());
}

export function getPrefs(): Prefs {
  return state;
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}
