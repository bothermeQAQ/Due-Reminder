/** Button styling, usable from server components too (no "use client"). */
import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "quiet";
export type ButtonSize = "sm" | "md";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-action-wash text-action-ink hover:bg-action-hover disabled:opacity-50",
  secondary: "bg-button text-ink hover:bg-button-hover disabled:text-ink-3",
  ghost: "text-ink-2 hover:bg-subtle hover:text-ink disabled:text-ink-3",
  quiet: "text-accent-text hover:bg-accent-soft disabled:opacity-50",
  danger: "bg-surface text-danger border border-line-strong hover:bg-danger-soft hover:border-danger/40 disabled:opacity-50",
};
// Touch devices get 40px controls; pointer devices keep the denser 28/32px.
const SIZE: Record<ButtonSize, string> = {
  sm: "h-7 px-2.5 text-small gap-1.5 pointer-coarse:h-9",
  md: "h-8 px-3 text-body gap-1.5 pointer-coarse:h-11 pointer-coarse:px-4",
};

export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", className?: string) {
  return cn(
    "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-control font-semibold transition-[background,color,transform] motion-safe:active:scale-[0.98] disabled:cursor-not-allowed",
    SIZE[size],
    VARIANT[variant],
    className,
  );
}

