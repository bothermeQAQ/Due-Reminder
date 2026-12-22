"use client";
import { Plus } from "lucide-react";
import { DateTime } from "luxon";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import type { TaskType } from "@/lib/types";
import { CourseDot, Kbd, cn, useToast } from "@/components/ui";
import { useAppData } from "./AppData";

interface Parsed {
  text: string;
  title: string;
  type: TaskType;
  courseId: string | null;
  unknownCourseCode: string | null;
  dueAt: string | null;
  allDay: boolean;
  dateText: string | null;
  warnings: string[];
}

export interface QuickAddHandle {
  focus: () => void;
}

/**
 * One line of natural language → a task. The line under the input says exactly what was
 * understood before anything is saved ("Fri Nov 27, 11:59 PM · DSC 190 · Homework").
 */
export const QuickAdd = forwardRef<QuickAddHandle, { onAdded?: (id: string) => void; autoFocus?: boolean; className?: string; defaultCourseId?: string; compact?: boolean }>(function QuickAdd(
  { onAdded, autoFocus, className, defaultCourseId, compact },
  ref,
) {
  const { tz, courses } = useAppData();
  const toast = useToast();
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<(Parsed & { input: string }) | null>(null);
  const [focused, setFocused] = useState(false);
  // A ref, not state: a second Enter can arrive before React renders.
  const saving = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const h = setTimeout(async () => {
      try {
        const result = await api<Parsed>("/api/tasks/parse", { method: "POST", json: { text: q } });
        if (!cancelled) setParsed({ ...result, input: q });
      } catch {
        /* parsing is a preview only */
      }
    }, 160);
    return () => { cancelled = true; clearTimeout(h); };
  }, [text]);

  const current = text.trim().length >= 2 && parsed?.input === text.trim() ? parsed : null;
  const courseId = current?.courseId ?? (current?.unknownCourseCode ? null : defaultCourseId ?? null);
  const course = courses.find((c) => c.id === courseId);

  const submit = async () => {
    const q = text.trim();
    if (!q || saving.current) return;
    saving.current = true;
    try {
      const p = current?.text ? current : await api<Parsed>("/api/tasks/parse", { method: "POST", json: { text: q } });
      const r = await api<{ id: string }>("/api/tasks", {
        method: "POST",
        json: {
          title: p.title,
          type: p.type === "other" ? "assignment" : p.type,
          courseId: p.courseId ?? (p.unknownCourseCode ? null : defaultCourseId ?? null),
          newCourseCode: p.unknownCourseCode ?? undefined,
          dueAt: p.dueAt,
          allDay: p.allDay,
          dateStatus: p.dueAt ? (p.allDay ? "time_assumed" : "confirmed") : "tbd",
          dateText: p.dateText,
        },
      });
      setText("");
      setParsed(null);
      toast.undo(`Added “${p.title}”`, async () => {
        await api("/api/tasks/bulk", { method: "POST", json: { ids: [r.id], action: "delete" } });
        await refreshAll();
      });
      onAdded?.(r.id);
      // Saved: a list that fails to refresh here retries by itself and isn't a failed add.
      await refreshAll().catch(() => undefined);
    } catch (e) {
      toast.error(e);
    } finally {
      saving.current = false;
    }
  };

  const when = current?.dueAt ? DateTime.fromISO(current.dueAt, { zone: tz }) : null;
  return (
    <div className={className}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className={cn("flex items-center gap-2.5 rounded-lg bg-subtle px-3.5 transition-shadow focus-within:ring-2 focus-within:ring-accent-text", compact ? "h-9" : "h-12")}
      >
        <Plus className="h-4 w-4 shrink-0 text-accent-text" aria-hidden />
        <input
          ref={input}
          value={text}
          // The dialog's focus trap moves focus here. The autoFocus attribute would do it before the
          // trap notes what opened the dialog, and focus couldn't go back there.
          data-autofocus={autoFocus || undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter that confirms an input-method choice (Chinese, Japanese…) isn't a submit.
            if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
            if (e.key === "Escape") {
              setText("");
              (e.target as HTMLInputElement).blur();
            }
          }}
          aria-label="Add a task"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={focused ? "HW 5 Friday 5pm" : "Add a task"}
          className="h-full min-w-0 flex-1 bg-transparent text-body text-ink placeholder:text-ink-3 focus:outline-none pointer-coarse:text-body-lg"
          enterKeyHint="done"
        />
        {text && <Kbd className="hidden sm:inline-flex">↵</Kbd>}
      </form>
      {current && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-1 text-meta text-ink-3 tnum" aria-live="polite">
          <span className="text-ink-2">{current.title}</span>
          <span aria-hidden>·</span>
          <span className={when ? "text-ink-2" : ""}>{when ? when.toFormat(current.allDay ? "ccc LLL d (no time)" : "ccc LLL d, h:mm a") : "no date"}</span>
          <span aria-hidden>·</span>
          {course ? (
            <span className="inline-flex items-center gap-1 text-ink-2">
              <CourseDot color={course.color} size={7} />
              {course.code}
            </span>
          ) : current.unknownCourseCode ? (
            <span className="text-ink-2">new course {current.unknownCourseCode}</span>
          ) : (
            <span>no course</span>
          )}
          <span aria-hidden>·</span>
          <span>{TYPE_LABELS[current.type === "other" ? "assignment" : current.type]}</span>
          {current.warnings.filter((w) => !w.includes("isn't one of your courses")).map((w) => (
            <span key={w} className="basis-full text-warn">
              {w}
            </span>
          ))}
        </p>
      )}
    </div>
  );
});
