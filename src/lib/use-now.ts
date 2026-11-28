"use client";
import { useEffect, useState } from "react";

/** Current time, refreshed every `ms` (relative labels and "overdue" stay correct while the page is open). */
export function useNow(ms = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), ms);
    const vis = () => document.visibilityState === "visible" && setNow(Date.now());
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(h);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [ms]);
  return now;
}
