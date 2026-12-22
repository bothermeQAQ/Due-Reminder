"use client";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "./cn";
import { IconButton } from "./Button";
import { useMounted } from "@/lib/use-client";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Focus management for modal layers (audit E6): moves focus in, keeps Tab inside, closes on Escape,
 * and returns focus to whatever opened the layer.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, onEscape?: () => void) {
  const esc = useRef(onEscape);
  useLayoutEffect(() => {
    esc.current = onEscape;
  });
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el;
    first.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        esc.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const [a, z] = [items[0], items[items.length - 1]];
      if (e.shiftKey && document.activeElement === a) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [active, ref]);
}

function useBodyLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [active]);
}

function Portal({ children }: { children: ReactNode }) {
  const mounted = useMounted();
  return mounted ? createPortal(children, document.body) : null;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tid = useId();
  useFocusTrap(ref, open, onClose);
  useBodyLock(open);
  if (!open) return null;
  return (
    <Portal>
      <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
        <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden />
        <div
          ref={ref}
          role="dialog"
          aria-modal="true"
          aria-labelledby={tid}
          tabIndex={-1}
          className={cn(
            "anim-sheet relative flex max-h-[92vh] w-full flex-col rounded-t-panel bg-surface shadow-pop sm:anim-pop sm:rounded-panel",
            size === "sm" ? "sm:max-w-sm" : size === "lg" ? "sm:max-w-2xl" : "sm:max-w-lg",
          )}
        >
          <div className="flex items-start gap-3 px-5 pb-2 pt-5">
            <div className="min-w-0 flex-1">
              <h2 id={tid} className="text-section font-semibold text-ink">
                {title}
              </h2>
              {description && <p className="mt-1 text-small text-ink-2">{description}</p>}
            </div>
            <IconButton label="Close" size="sm" onClick={onClose} className="-mr-1 -mt-1">
              <X className="h-4 w-4" />
            </IconButton>
          </div>
          {children && <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-5 py-3">{children}</div>}
          {footer && <div className="pb-safe flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </div>
      </div>
    </Portal>
  );
}

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function useIsMobile(query = "(max-width: 767px)") {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const set = () => setM(mq.matches);
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, [query]);
  return m;
}

/**
 * Inspector / side sheet.
 * Desktop: a non-modal panel on the right — the list behind it stays usable (j/k moves the selection
 * and the inspector follows). Escape closes it.
 * Mobile: a modal full-height sheet from the bottom with a focus trap.
 */
export function Sheet({ open, onClose, label, children, width = 440 }: { open: boolean; onClose: () => void; label: string; children: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  useFocusTrap(ref, open && mobile, onClose);
  useBodyLock(open && mobile);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open || mobile) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !(isTyping(e.target) && ref.current?.contains(e.target as Node) === false)) close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, mobile]);
  if (!open) return null;
  if (!mobile)
    return (
      <Portal>
        <aside
          ref={ref}
          aria-label={label}
          style={{ width }}
          className="anim-panel fixed inset-y-0 right-0 z-40 flex flex-col border-l border-line bg-surface shadow-pop"
        >
          {children}
        </aside>
      </Portal>
    );
  return (
    <Portal>
      <div className="fixed inset-0 z-40">
        <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden />
        <div ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className="anim-sheet absolute inset-x-0 bottom-0 top-8 flex flex-col rounded-t-panel bg-surface shadow-sheet">
          {children}
        </div>
      </div>
    </Portal>
  );
}

export interface MenuItem {
  label: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: ReactNode;
}

/** A small popover menu with arrow-key navigation. `trigger` receives the props to spread on the button. */
export function Menu({ trigger, items, align = "end", label }: { trigger: (p: { onClick: () => void; "aria-haspopup": "menu"; "aria-expanded": boolean; ref: (el: HTMLButtonElement | null) => void }) => ReactNode; items: Array<MenuItem | "divider">; align?: "start" | "end"; label: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null);
  // The trigger element lives in state (a callback ref), so render never touches a ref.
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const hasEnabledItem = items.some((it) => it !== "divider" && !it.disabled);
  const place = useCallback(() => {
    const r = btn?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom > 240;
    setPos({ top: below ? r.bottom + 4 : Math.max(8, r.top - 4 - Math.min(320, items.length * 34)), ...(align === "end" ? { right: Math.max(8, window.innerWidth - r.right) } : { left: Math.max(8, r.left) }) });
  }, [align, items.length, btn]);
  useEffect(() => {
    if (!open) return;
    const first = menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])');
    first?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn?.contains(e.target as Node)) close();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open, close, btn, hasEnabledItem]);
  const onKey = (e: React.KeyboardEvent) => {
    const els = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      els[(i + 1) % els.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      els[(i - 1 + els.length) % els.length]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      e.stopPropagation();
      close();
      btn?.focus();
    }
  };
  return (
    <>
      {trigger({
        onClick: () => {
          // Position is measured when opening (an event), not in an effect.
          if (!open) place();
          setOpen((o) => !o);
        },
        "aria-haspopup": "menu",
        "aria-expanded": open,
        ref: setBtn,
      })}
      {open && pos && (
        <Portal>
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            onKeyDown={onKey}
            style={{ top: pos.top, left: pos.left, right: pos.right }}
            className="anim-pop fixed z-[60] min-w-[200px] max-w-[300px] rounded-panel border border-line bg-surface p-1 shadow-pop"
          >
            {items.map((it, i) =>
              it === "divider" ? (
                <div key={i} className="my-1 h-px bg-line" />
              ) : (
                <button
                  key={i}
                  role="menuitem"
                  type="button"
                  disabled={it.disabled}
                  onClick={() => {
                    close();
                    it.onSelect();
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-6 rounded-[5px] px-2.5 py-1.5 text-left text-body outline-none hover:bg-subtle focus:bg-subtle disabled:opacity-40 pointer-coarse:py-2.5",
                    it.danger ? "text-danger" : "text-ink",
                  )}
                >
                  <span>{it.label}</span>
                  {it.hint && <span className="text-meta text-ink-3">{it.hint}</span>}
                </button>
              ),
            )}
          </div>
        </Portal>
      )}
    </>
  );
}
