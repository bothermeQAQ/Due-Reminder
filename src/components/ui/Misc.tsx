import type { ReactNode } from "react";
import { cn } from "./cn";

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-line-strong bg-surface px-1 font-sans text-[11px] font-medium leading-none text-ink-3", className)}>{children}</kbd>;
}

export function CourseDot({ color, className, size = 8 }: { color?: string | null; className?: string; size?: number }) {
  return <span aria-hidden className={cn("inline-block shrink-0 rounded-full", className)} style={{ width: size, height: size, background: color ?? "var(--line-strong)" }} />;
}

/** Page title in the serif, with an optional quiet line underneath and actions on the right. */
export function PageTitle({ title, sub, actions, className }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={cn("mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3", className)}>
      <div className="min-w-0">
        <h1 className="font-serif text-[24px] font-semibold leading-[30px] tracking-[-0.01em] text-ink md:text-title">{title}</h1>
        {sub && <p className="mt-1 text-small text-ink-3 tnum">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** List group heading: sentence case, ink, with an optional count and a hairline. */
export function SectionHeading({ children, count, aside, id, className, tone }: { children: ReactNode; count?: number; aside?: ReactNode; id?: string; className?: string; tone?: "danger" | "exam" | "warn" }) {
  return (
    <div id={id} className={cn("flex items-baseline gap-2 border-b border-line pb-1.5 pt-6 first:pt-0", className)}>
      <h2 className={cn("text-small font-semibold", tone === "danger" ? "text-danger" : tone === "exam" ? "text-exam" : tone === "warn" ? "text-warn" : "text-ink")}>{children}</h2>
      {count !== undefined && <span className="text-meta text-ink-3 tnum">{count}</span>}
      {aside && <div className="ml-auto text-meta text-ink-3">{aside}</div>}
    </div>
  );
}

/** A single serif sentence, optionally with one action. */
export function Empty({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("py-10 text-center", className)}>
      <p className="mx-auto max-w-md font-serif text-[17px] leading-relaxed text-ink-2">{children}</p>
      {action && <div className="mt-4 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export function Skeleton({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-0", className)} aria-busy aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-line py-3">
          <span className="h-4 w-4 rounded-full bg-subtle" />
          <span className="h-3 rounded bg-subtle" style={{ width: `${40 + ((i * 17) % 35)}%` }} />
          <span className="ml-auto h-3 w-16 rounded bg-subtle" />
        </div>
      ))}
    </div>
  );
}

/** Plain-language status line with a small state mark (no badge chrome). */
export function StatusLine({ tone, children, className }: { tone: "ok" | "warn" | "error" | "off" | "info"; children: ReactNode; className?: string }) {
  const dot = { ok: "bg-accent", warn: "bg-warn", error: "bg-danger", off: "bg-line-strong", info: "bg-exam" }[tone];
  const text = { ok: "text-ink-2", warn: "text-warn", error: "text-danger", off: "text-ink-3", info: "text-ink-2" }[tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-small", text, className)}>
      <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot)} />
      {children}
    </span>
  );
}

/** A settings-style group: title on the left (desktop), content on the right; hairline between groups. */
export function Group({ title, description, children, id, className }: { title: ReactNode; description?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return (
    <section id={id} className={cn("grid scroll-mt-20 gap-x-10 gap-y-3 border-b border-line py-7 first:pt-0 last:border-0 md:grid-cols-[220px_1fr]", className)}>
      <div>
        <h2 className="text-body font-semibold text-ink">{title}</h2>
        {description && <p className="mt-1 text-small text-ink-3">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function Note({ children, tone = "plain", className }: { children: ReactNode; tone?: "plain" | "warn" | "danger" | "accent"; className?: string }) {
  return (
    <div
      className={cn(
        "rounded-control border-l-2 px-3 py-2 text-small",
        tone === "warn" ? "border-warn bg-warn-soft text-ink" : tone === "danger" ? "border-danger bg-danger-soft text-ink" : tone === "accent" ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-subtle text-ink-2",
        className,
      )}
    >
      {children}
    </div>
  );
}
