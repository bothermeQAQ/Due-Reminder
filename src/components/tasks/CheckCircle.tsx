"use client";
import { cn } from "@/components/ui";
import { isSubmitted } from "@/lib/tasks";
import type { TaskDTO } from "@/lib/types";

/**
 * The task check. Three visibly different states (audit A4):
 *  - open: hollow ring
 *  - done by you: filled ink-green disc with a white check
 *  - submitted (reported by Canvas/Gradescope): ring with a green check inside — you can still
 *    toggle your own "done" on top, but the platform's state is shown regardless.
 */
export function CheckCircle({ task, onToggle, size = 18, className }: { task: Pick<TaskDTO, "status" | "submissionStatus" | "title" | "type" | "startAt">; onToggle: () => void; size?: number; className?: string }) {
  const done = task.status === "done";
  const submitted = isSubmitted(task);
  const label = done ? `Mark “${task.title}” not done` : `Mark “${task.title}” done`;
  return (
    <button
      type="button"
      aria-pressed={done}
      aria-label={label}
      title={submitted && !done ? "Submitted (reported by the course platform)" : label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={cn("group/check relative grid shrink-0 place-items-center rounded-full pointer-coarse:-m-2 pointer-coarse:p-2", className)}
    >
      <span
        className={cn(
          "grid place-items-center rounded-full border-[1.5px] transition-colors",
          done ? "anim-check border-accent bg-accent" : submitted ? "border-accent bg-transparent" : "border-ink-3/70 group-hover/check:border-accent",
        )}
        style={{ width: size, height: size }}
      >
        {(done || submitted) && (
          <svg viewBox="0 0 12 12" className={cn("h-[10px] w-[10px]", done ? "text-accent-ink" : "text-accent")} aria-hidden>
            <path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {!done && !submitted && (
          <svg viewBox="0 0 12 12" className="h-[10px] w-[10px] text-accent opacity-0 transition-opacity group-hover/check:opacity-60" aria-hidden>
            <path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
    </button>
  );
}
