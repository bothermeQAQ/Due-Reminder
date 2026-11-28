"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "./cn";

type Tone = "info" | "error";
interface ToastItem {
  id: number;
  tone: Tone;
  message: ReactNode;
  action?: { label: string; run: () => void | Promise<void> };
  ms: number;
}
interface ToastApi {
  /** Plain message. */
  (message: ReactNode, opts?: { tone?: Tone; ms?: number }): void;
  /** Message with an Undo button (kept a little longer). */
  undo: (message: ReactNode, run: () => void | Promise<void>) => void;
  error: (e: unknown) => void;
}

const Ctx = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((l) => l.filter((x) => x.id !== id)), []);
  const push = useCallback((t: Omit<ToastItem, "id">) => {
    const id = ++seq.current;
    setItems((l) => [...l.slice(-2), { ...t, id }]);
  }, []);
  // Stable for the provider's lifetime (push never changes).
  const [api] = useState<ToastApi>(() => {
    const fn = ((message: ReactNode, opts?: { tone?: Tone; ms?: number }) => push({ message, tone: opts?.tone ?? "info", ms: opts?.ms ?? 3500 })) as ToastApi;
    fn.undo = (message, run) => push({ message, tone: "info", ms: 7000, action: { label: "Undo", run } });
    fn.error = (e) => push({ message: e instanceof Error ? e.message : String(e), tone: "error", ms: 6000 });
    return fn;
  });
  return (
    <Ctx.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+72px)] z-[70] flex flex-col items-center gap-2 px-4 md:bottom-6">
        {items.map((t) => (
          <ToastView key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

function ToastView({ t, dismiss }: { t: ToastItem; dismiss: (id: number) => void }) {
  const [hover, setHover] = useState(false);
  const onDone = () => dismiss(t.id);
  useEffect(() => {
    if (hover) return;
    const h = setTimeout(() => dismiss(t.id), t.ms);
    return () => clearTimeout(h);
  }, [hover, t.ms, t.id, dismiss]);
  return (
    <div
      role={t.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className={cn("anim-pop pointer-events-auto flex max-w-[min(560px,100%)] items-center gap-3 rounded-panel border bg-ink px-4 py-2.5 text-body text-canvas shadow-pop", t.tone === "error" ? "border-danger" : "border-transparent")}
    >
      <span className="min-w-0">{t.message}</span>
      {t.action && (
        <button
          type="button"
          className="-my-1 -mr-1 shrink-0 rounded-control px-2 py-1 font-semibold text-canvas underline-offset-2 hover:underline"
          onClick={async () => {
            onDone();
            await t.action!.run();
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  );
}

export function useToast(): ToastApi {
  const c = useContext(Ctx);
  if (!c) throw new Error("useToast outside ToastProvider");
  return c;
}
