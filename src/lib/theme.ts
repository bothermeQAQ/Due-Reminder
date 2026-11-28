"use client";
/**
 * Appearance: "system" (default), "light" or "dark", stored per device. `data-theme` on <html> is
 * always the *resolved* theme so CSS and the `dark:` variant agree; THEME_SCRIPT runs before first
 * paint (no flash). Without JavaScript the CSS media query still follows the system.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

export type ThemePref = "system" | "light" | "dark";
const KEY = "dr-theme";
const EVENT = "dr-theme-change";

export const THEME_SCRIPT = `(function(){try{var p=localStorage.getItem("${KEY}")||"system";var d=p==="dark"||(p==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";document.documentElement.dataset.themePref=p;}catch(e){}})();`;

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function apply(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themePref = pref;
}

function subscribe(cb: () => void) {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onSystem = () => {
    if (readPref() === "system") apply("system");
    cb();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      apply(readPref());
      cb();
    }
  };
  mq.addEventListener("change", onSystem);
  window.addEventListener("storage", onStorage);
  window.addEventListener(EVENT, cb);
  return () => {
    mq.removeEventListener("change", onSystem);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(EVENT, cb);
  };
}

const snapshot = () => `${readPref()}|${document.documentElement.dataset.theme === "dark" ? "dark" : "light"}`;

export function useTheme(): { pref: ThemePref; resolved: "light" | "dark"; setPref: (p: ThemePref) => void } {
  const snap = useSyncExternalStore(subscribe, snapshot, () => "system|light");
  const [pref, resolved] = snap.split("|") as [ThemePref, "light" | "dark"];
  // Keep the attribute right if the system theme changed while the page was hidden.
  useEffect(() => apply(readPref()), []);
  const setPref = useCallback((p: ThemePref) => {
    try {
      if (p === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, p);
    } catch {
      /* storage blocked: still apply for this page */
    }
    apply(p);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return { pref, resolved, setPref };
}
