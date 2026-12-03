import { cn } from "./cn";
import { WorldTree } from "./WorldTree";

export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" className={cn("shrink-0 text-ink", className)}>
      <WorldTree />
    </svg>
  );
}

export function Logo({ size = 28, className, withText = true }: { size?: number; className?: string; withText?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-ink", className)}>
      <LogoMark size={size} />
      {withText && <span className="whitespace-nowrap text-[18px] font-[650] leading-none tracking-[-0.035em]">Due Reminder</span>}
    </span>
  );
}
