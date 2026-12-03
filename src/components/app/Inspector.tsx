"use client";
/**
 * Task inspector state lives in the URL (`?task=<id>`), so reminder links (`/tasks?task=…`) open
 * the right task anywhere. Uses the native History API (synced by Next.js) so moving through a list
 * with j/k doesn't trigger a server round trip.
 */
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { TaskInspector } from "@/components/tasks/TaskInspector";

interface InspectorApi {
  openId: string | null;
  open: (id: string, opts?: { focus?: "date" | "title" | "history" }) => void;
  close: () => void;
}

const Ctx = createContext<InspectorApi>({ openId: null, open: () => {}, close: () => {} });

export function InspectorProvider({ children }: { children: ReactNode }) {
  const sp = useSearchParams();
  const pathname = usePathname();
  const openId = sp.get("task");
  const [focus, setFocus] = useState<{ id: string; field: "date" | "title" | "history" } | null>(null);
  const setParam = useCallback(
    (id: string | null) => {
      const p = new URLSearchParams(window.location.search);
      if (id) p.set("task", id);
      else p.delete("task");
      const q = p.toString();
      window.history.replaceState(null, "", `${pathname}${q ? `?${q}` : ""}`);
    },
    [pathname],
  );
  const open = useCallback(
    (id: string, opts?: { focus?: "date" | "title" | "history" }) => {
      setFocus(opts?.focus ? { id, field: opts.focus } : null);
      setParam(id);
    },
    [setParam],
  );
  const close = useCallback(() => {
    setFocus(null);
    setParam(null);
  }, [setParam]);
  const api = useMemo(() => ({ openId, open, close }), [openId, open, close]);
  // Wide screens make room for the panel instead of covering the list.
  useEffect(() => {
    if (openId) document.documentElement.dataset.inspector = "open";
    else delete document.documentElement.dataset.inspector;
  }, [openId]);
  return (
    <Ctx.Provider value={api}>
      {children}
      {openId && <TaskInspector key={`${openId}:${focus?.field ?? "details"}`} id={openId} onClose={close} focusField={focus?.id === openId ? focus.field : null} />}
    </Ctx.Provider>
  );
}

export function useInspector() {
  return useContext(Ctx);
}
