"use client";
import { cn } from "@/components/ui";
import { isSubmitted } from "@/lib/tasks";
import type { TaskDTO } from "@/lib/types";

/**
 * The task check. Three visibly different states (audit A4):
 *  - open: hollow ring
 *  - done by you: filled accent disc with a contrasting check
 *  - submitted (reported by Canvas/Gradescope): ring with a colored check inside — you can still
 *    toggle your own "done" on top, but the platform's state is shown regardless.
 */
export function CheckCircle({ task, onToggle, size = 20, className }: { task: Pick<TaskDTO, "status" | "submissionStatus" | "title" | "type" | "startAt">; onToggle: () => void; size?: number; className?: string }) {
  const done = task.status === "done";
  const submitted = isSubmitted(task);
  const label = done ? `Mark “${task.title}” not done` : `Mark “${task.title}” done`;
  return (
    <button
      type="button"
      aria-pressed={done}
      aria-label={label}
      title={submitted && !done ? "Submitted (reported by the course platform)" : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={cn("group/check relative grid shrink-0 place-items-center rounded-full before:absolute before:-inset-1 pointer-coarse:before:-inset-3", className)}
    >
      <span
        className={cn(
          "grid place-items-center rounded-full border-[1.5px] transition-[color,background,transform] motion-safe:group-active/check:scale-90",
          done ? "anim-check border-leaf bg-leaf" : submitted ? "border-leaf bg-transparent" : "border-ink-3 bg-surface group-hover/check:border-leaf group-hover/check:bg-leaf-soft",
        )}
        style={{ width: size, height: size }}
      >
        {(done || submitted) && (
          <svg viewBox="0 0 12 12" className={cn("h-[10px] w-[10px]", done ? "text-leaf-ink" : "text-leaf")} aria-hidden>
            <path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {!done && !submitted && (
          <svg viewBox="0 0 12 12" className="h-[10px] w-[10px] text-leaf opacity-0 transition-opacity group-hover/check:opacity-60" aria-hidden>
            <path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
    </button>
  );
}
