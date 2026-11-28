import { cn } from "./cn";

/**
 * The margin rule: a page outline, a green margin line, and one stroke written in the margin.
 * Uses currentColor for the ink so it follows the theme.
 */
export function LogoMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden className={cn("shrink-0", className)}>
      <rect x="3.25" y="1.75" width="13.5" height="16.5" rx="2.25" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.25 1.75v16.5" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M9.75 7.25h4M9.75 10.25h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
      <path d="M9.75 13.25h2.5" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ size = 20, className, withText = true }: { size?: number; className?: string; withText?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-ink", className)}>
      <LogoMark size={size} />
      {withText && <span className="font-serif text-[17px] font-semibold leading-none tracking-[-0.01em]">Due Reminder</span>}
    </span>
  );
}
