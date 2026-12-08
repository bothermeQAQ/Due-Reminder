"use client";
import { MoreHorizontal } from "lucide-react";
import { memo } from "react";
import { IconButton, Menu, cn } from "@/components/ui";
import { ChangeLine, TaskLine } from "./TaskLine";
import { fmtChangeValue, TYPE_LABELS } from "@/lib/format";
import { dueParts, exceptionNote, isComplete, isExamLike, isSubmitted, tone, TONE_TEXT } from "@/lib/tasks";
import type { TaskDTO } from "@/lib/types";
import { CheckCircle } from "./CheckCircle";

export interface RowActions {
  open: (t: TaskDTO, focus?: "history") => void;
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
  inOverdueGroup,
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
  inOverdueGroup?: boolean;
  /** "time": the group already names the day, show only the time. "week": it names the week a week-only task is in. */
  dateMode?: "day" | "time" | "week";
  onPointerSelect?: (t: TaskDTO, e: React.MouseEvent) => boolean;
}) {
  const tn = tone(t, now);
  const due = dueParts(t, tz, now);
  const note = exceptionNote(t, tz, now);
  const complete = isComplete(t);
  const change = t.recentChange;
  const moved = !complete && note?.text.startsWith("Moved from") && change?.from && change.to;
  const right = dateMode === "time" ? due.time || (due.noTime ? "No time" : "")
    : dateMode === "week" ? ""
    : due.time ? `${due.day} · ${due.time}` : due.day;
  return (
    <li
      data-task-id={t.id}
      data-selected={selected || undefined}
      className={cn(
        "task-row group/row relative flex cursor-default items-start gap-3 rounded-lg px-2.5 py-2.5 transition-colors pointer-coarse:py-3",
        selected ? "bg-accent-soft" : active ? "bg-subtle" : "hover:bg-subtle",
        focused && "shadow-[inset_0_0_0_1.5px_var(--accent-text)]",
      )}
      onClick={(e) => {
        if (onPointerSelect?.(t, e)) return;
        actions.open(t);
      }}
    >
      {selected && <span className="sr-only">Selected.</span>}
      <CheckCircle task={t} onToggle={() => actions.toggle(t)} className="mt-[1px]" />
      <TaskLine
        title={<button type="button" className="text-left hover:underline">{t.title}</button>} exam={isExamLike(t) && !complete ? TYPE_LABELS[t.type] : undefined}
        course={showCourse ? (t.course ?? undefined) : undefined}
        due={right} dueClass={due.noTime && dateMode === "time" ? "text-ink-3" : TONE_TEXT[tn]}
        done={complete} muted={t.lifecycle !== "active"}
      >
        {t.requirement === "optional" && !complete && <span className="text-meta text-ink-3">Optional</span>}
        {isSubmitted(t) && <span className="text-meta text-leaf">{t.submissionStatus === "graded" ? "Graded" : t.submissionStatus === "excused" ? "Excused" : "Submitted"}</span>}
        {!complete && t.submissionStatus === "missing" && <span className="text-meta text-danger">Marked missing</span>}
        {note && !complete && !(inOverdueGroup && note.text === "Overdue") && (
          <div className="mt-1 text-meta">
            {moved && change ? (
              <button type="button" aria-label={`View deadline history for ${t.title}`} onClick={(e) => {
                e.stopPropagation();
                actions.open(t, "history");
              }}>
                <ChangeLine before={fmtChangeValue(change.field, change.from, tz, change.fromAllDay, t.timezone)} after={fmtChangeValue(change.field, change.to, tz, change.toAllDay, t.timezone)} />
              </button>
            ) : <span className={NOTE_TONE[note.tone]}>{note.text}</span>}
          </div>
        )}
      </TaskLine>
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
