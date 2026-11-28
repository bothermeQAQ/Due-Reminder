"use client";
import { MoreHorizontal } from "lucide-react";
import { memo } from "react";
import { CourseDot, IconButton, Menu, cn } from "@/components/ui";
import { TYPE_LABELS } from "@/lib/format";
import { dueParts, exceptionNote, isComplete, isSubmitted, tone, TONE_TEXT } from "@/lib/tasks";
import type { TaskDTO } from "@/lib/types";
import { CheckCircle } from "./CheckCircle";

export interface RowActions {
  open: (t: TaskDTO) => void;
  toggle: (t: TaskDTO) => void;
  remove: (t: TaskDTO) => void;
  editDate: (t: TaskDTO) => void;
}

const NOTE_TONE = { danger: "text-danger", warn: "text-warn", exam: "text-exam", accent: "text-accent-text", plain: "text-ink-3" } as const;

export const TaskRow = memo(function TaskRow({
  task: t,
  tz,
  now,
  actions,
  focused,
  selected,
  active,
  showCourse = true,
  dateMode = "day",
  onPointerSelect,
}: {
  task: TaskDTO;
  tz: string;
  now: number;
  actions: RowActions;
  focused?: boolean;
  selected?: boolean;
  /** Shown in the inspector right now. */
  active?: boolean;
  showCourse?: boolean;
  /** "time": the group already names the day, show only the time. */
  dateMode?: "day" | "time";
  onPointerSelect?: (t: TaskDTO, e: React.MouseEvent) => boolean;
}) {
  const tn = tone(t, now);
  const due = dueParts(t, tz, now);
  const note = exceptionNote(t, tz, now);
  const complete = isComplete(t);
  const exam = tn === "exam";
  const right = dateMode === "time" ? due.time || (due.noTime ? "No time" : "") : due.time ? `${due.day} · ${due.time}` : due.day;
  return (
    <li
      data-task-id={t.id}
      data-selected={selected || undefined}
      className={cn(
        "group/row relative flex cursor-default items-start gap-3 border-b border-line px-2 py-2 pointer-coarse:py-3",
        selected ? "bg-accent-soft" : active ? "bg-subtle" : "hover:bg-subtle/70",
        focused && "shadow-[inset_2px_0_0_var(--accent)]",
      )}
      onClick={(e) => {
        if (onPointerSelect?.(t, e)) return;
        actions.open(t);
      }}
    >
      {selected && <span className="sr-only">Selected.</span>}
      <CheckCircle task={t} onToggle={() => actions.toggle(t)} className="mt-[1px]" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-3">
          <p className={cn("min-w-0 flex-1 truncate text-body pointer-coarse:text-body-lg", complete ? "text-ink-3 line-through decoration-ink-3/50" : t.lifecycle !== "active" ? "text-ink-3" : "text-ink")}>{t.title}</p>
          <span className={cn("shrink-0 text-small tnum", complete ? "text-ink-3" : due.noTime && dateMode === "time" ? "text-ink-3" : TONE_TEXT[tn])}>{right}</span>
        </div>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-meta text-ink-3">
          {showCourse && (
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <CourseDot color={t.course?.color} size={7} />
              <span className="text-ink-2">{t.course?.code ?? "No course"}</span>
            </span>
          )}
          {showCourse && <span aria-hidden>·</span>}
          <span className={cn("shrink-0", exam && !complete && "text-exam")}>{TYPE_LABELS[t.type]}</span>
          {isSubmitted(t) && (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0 text-accent-text">{t.submissionStatus === "graded" ? "Graded" : t.submissionStatus === "excused" ? "Excused" : "Submitted"}</span>
            </>
          )}
          {!complete && t.submissionStatus === "missing" && (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0 text-danger">Marked missing</span>
            </>
          )}
          {note && !complete && (
            <>
              <span aria-hidden>·</span>
              <span className={cn("truncate", NOTE_TONE[note.tone])}>{note.text}</span>
            </>
          )}
          {t.isDemo && (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0">sample</span>
            </>
          )}
        </p>
      </div>
      <div className="-my-0.5 -mr-1 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100 pointer-coarse:hidden" onClick={(e) => e.stopPropagation()}>
        <Menu
          label={`Actions for ${t.title}`}
          items={[
            { label: "Open", onSelect: () => actions.open(t), hint: "↵" },
            { label: complete ? "Mark not done" : "Mark done", onSelect: () => actions.toggle(t), hint: "X" },
            { label: "Change date…", onSelect: () => actions.editDate(t), hint: "E" },
            ...(t.url && /^https?:\/\//.test(t.url) ? [{ label: "Open on the course site", onSelect: () => window.open(t.url!, "_blank", "noopener,noreferrer") }] : []),
            "divider",
            { label: "Delete", danger: true, onSelect: () => actions.remove(t), hint: "⌫" },
          ]}
          trigger={(p) => (
            <IconButton size="sm" label="More actions" {...p}>
              <MoreHorizontal className="h-4 w-4" />
            </IconButton>
          )}
        />
      </div>
    </li>
  );
});
