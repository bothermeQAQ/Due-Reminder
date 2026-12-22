"use client";
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "./cn";

const control =
  "w-full rounded-control border border-line-strong bg-surface px-2.5 text-body text-ink placeholder:text-ink-3 transition-colors hover:border-ink-3/60 focus:border-accent focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent-text disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-danger";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(control, "h-9 pointer-coarse:h-11 pointer-coarse:text-body-lg", className)} {...p} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cn(control, "py-2 leading-relaxed pointer-coarse:text-body-lg", className)} {...p} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...p }, ref) {
  return (
    <select
      ref={ref}
      className={cn(
        control,
        "h-8 appearance-none bg-[length:12px] bg-[right_8px_center] bg-no-repeat pr-7 pointer-coarse:h-11",
        "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 4.5l3 3 3-3' fill='none' stroke='%23888' stroke-width='1.5'/%3E%3C/svg%3E\")]",
        className,
      )}
      {...p}
    >
      {children}
    </select>
  );
});

export function Label({ htmlFor, children, className }: { htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <label htmlFor={htmlFor} className={cn("mb-1 block text-small font-medium text-ink-2", className)}>
      {children}
    </label>
  );
}

/** Label + control + hint/error. Pass a render function to receive the generated id. */
export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {error ? <p className="mt-1 text-small text-danger">{error}</p> : hint ? <p className="mt-1 text-small text-ink-3">{hint}</p> : null}
    </div>
  );
}

export function Switch({ checked, onChange, label, description, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean; id?: string }) {
  const auto = useId();
  const sid = id ?? auto;
  return (
    <div className={cn("flex items-start justify-between gap-4 py-2.5", disabled && "opacity-60")}>
      <label htmlFor={sid} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-body text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-small text-ink-3">{description}</span>}
      </label>
      <span className="relative mt-0.5 inline-flex h-5 w-9 shrink-0">
        <input id={sid} type="checkbox" role="switch" className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-default" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full border border-line-strong bg-subtle transition-colors peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-text"
        />
        <span aria-hidden className="pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)] transition-transform peer-checked:translate-x-4" />
      </span>
    </div>
  );
}

export function Checkbox({ checked, onChange, label, className, indeterminate }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; className?: string; indeterminate?: boolean }) {
  return (
    <label className={cn("inline-flex cursor-pointer items-center gap-2 text-body text-ink", className)}>
      <input
        type="checkbox"
        className="h-4 w-4 accent-[var(--accent)]"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = !!indeterminate;
        }}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

/** Segmented control (radio group). */
export function Segmented<T extends string>({ value, onChange, options, label, className, size = "md" }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: ReactNode }>; label: string; className?: string; size?: "sm" | "md" }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-control border border-line-strong bg-surface p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "whitespace-nowrap rounded-[4px] px-2.5 font-medium transition-colors",
            size === "sm" ? "h-6 text-meta pointer-coarse:h-8" : "h-7 text-small pointer-coarse:h-9",
            value === o.value ? "bg-subtle text-ink shadow-[inset_0_0_0_1px_var(--line)]" : "text-ink-3 hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ErrorText({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : typeof error === "string" ? error : "Something went wrong.";
  return (
    <p role="alert" className={cn("text-small text-danger", className)}>
      {msg}
    </p>
  );
}
