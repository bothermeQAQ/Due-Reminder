"use client";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { THEME_KEY as KEY } from "./theme-bootstrap";

export type ThemePref = "system" | "light" | "dark";
const EVENT = "dr-theme-change";

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "system" ? v : "light";
  } catch {
    return "light";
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
  const snap = useSyncExternalStore(subscribe, snapshot, () => "light|light");
  const [pref, resolved] = snap.split("|") as [ThemePref, "light" | "dark"];
  // Keep the attribute right if the system theme changed while the page was hidden.
  useEffect(() => apply(readPref()), []);
  const setPref = useCallback((p: ThemePref) => {
    try {
      localStorage.setItem(KEY, p);
    } catch {
      /* storage blocked: still apply for this page */
    }
    apply(p);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return { pref, resolved, setPref };
}
