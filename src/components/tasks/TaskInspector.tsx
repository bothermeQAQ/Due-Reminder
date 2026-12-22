"use client";
import Link from "next/link";
import { ExternalLink, MoreHorizontal, X } from "lucide-react";
import { DateTime } from "luxon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { SourceIcon } from "@/components/ui/SourceIcon";
import { editedDeadlineIso, fmtChangeValue, fmtDate, relative, SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import { eventIso, windowStartIso, isComplete, isExamLike, isScheduled, isSubmitted } from "@/lib/tasks";
import type { SourceDTO, TaskDetailDTO, TaskType } from "@/lib/types";
import { Button, CourseDot, IconButton, LoadError, Menu, Note, Segmented, Select, Sheet, Skeleton, cn, useToast } from "@/components/ui";
import { useAppData, useTaskActions } from "@/components/app/AppData";
import { CheckCircle } from "./CheckCircle";
import { useCopyForAI } from "@/components/app/CopyForAI";

const FIELD_LABEL: Record<string, string> = { due_at: "Due", late_due_at: "Late deadline", start_at: "Start", lifecycle: "Status at source", status: "Done", title: "Title", submission_status: "Submission", course_id: "Course", type: "Type" };
const REMINDER_CHOICES = [
  { m: 10080, label: "1 week" },
  { m: 4320, label: "3 days" },
  { m: 1440, label: "1 day" },
  { m: 720, label: "12 h" },
  { m: 180, label: "3 h" },
  { m: 60, label: "1 h" },
  { m: 15, label: "15 min" },
];

const safeHref = (u: string | null | undefined) => (u && /^https?:\/\//.test(u) ? u : null);

function Row({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid grid-cols-[96px_1fr] items-start gap-3 py-2", className)}>
      <div className="pt-1.5 text-small text-ink-3">{label}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Date + optional time in the user's zone. Commits on change (blur for time). */
function DateTimeEdit({
  value,
  tz,
  dateZone = tz,
  allDay,
  onCommit,
  autoFocus,
  allowClear,
  timeRequired,
  dayStart,
  label,
}: {
  value: string | null;
  tz: string;
  dateZone?: string;
  allDay: boolean;
  onCommit: (iso: string | null, allDay: boolean) => Promise<boolean>;
  autoFocus?: boolean;
  allowClear?: boolean;
  timeRequired?: boolean;
  /** A date with no time starts the day (an exam), instead of ending it (a deadline). */
  dayStart?: boolean;
  label: string;
}) {
  const d = value ? DateTime.fromISO(value, { zone: allDay ? dateZone : tz }) : null;
  const savedDate = d?.toISODate() ?? "";
  const savedTime = d && !allDay ? d.toFormat("HH:mm") : "";
  const [date, setDate] = useState(savedDate);
  const [time, setTime] = useState(savedTime);
  const [saving, setSaving] = useState(false);
  const commit = async (day: string, clock: string) => {
    if (saving || (day === savedDate && clock === savedTime)) return;
    let iso: string | null = null;
    if (day && timeRequired && !clock) {
      if (!value || day !== savedDate) return; // Wait for a time on the new day.
      setDate("");
    } else if (day) {
      iso = editedDeadlineIso(day, clock, tz, dateZone, dayStart);
      if (!iso) return;
    } else if (!allowClear) {
      setDate(savedDate);
      setTime(savedTime);
      return;
    } else if (!value) {
      return;
    }
    setSaving(true);
    if (!(await onCommit(iso, !!day && !clock))) {
      setDate(savedDate);
      setTime(savedTime);
    }
    setSaving(false);
  };
  const input = "h-8 rounded-control border border-line-strong bg-surface px-2 text-body text-ink tnum focus:border-accent focus:outline-none pointer-coarse:h-10";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        disabled={saving}
        type="date"
        aria-label={`${label} date`}
        className={input}
        value={date}
        autoFocus={autoFocus}
        onChange={(e) => {
          setDate(e.target.value);
          commit(e.target.value, time);
        }}
      />
      <input disabled={saving} type="time" aria-label={`${label} time`} className={cn(input, "w-[110px]")} value={time} onChange={(e) => setTime(e.target.value)} onBlur={() => commit(date, time)} />
      {time && !timeRequired && (
        <button
          disabled={saving}
          type="button"
          className="text-small text-ink-3 hover:text-ink"
          onClick={() => {
            setTime("");
            commit(date, "");
          }}
        >
          No time
        </button>
      )}
      {allowClear && date && (
        <button
          disabled={saving}
          type="button"
          className="text-small text-ink-3 hover:text-danger"
          onClick={() => {
            setDate("");
            setTime("");
            void commit("", "");
          }}
        >
          Remove
        </button>
      )}
    </div>
  );
}

/** When the source itself said it, as opposed to when Due Reminder last read it. */
const STATED_AT: Record<string, { label: string; allDay?: boolean }> = {
  web: { label: "Page edited" },
  github: { label: "File edited" },
  schedule_table: { label: "Sheet edited" },
  class_post: { label: "Posted", allDay: true },
  gmail: { label: "Sent" },
  email_file: { label: "Sent" },
  email_text: { label: "Sent" },
};

/** zone: the task's own time zone, where a date with no time is named. */
function SourceItem({ s, tz, zone, scheduled }: { s: SourceDTO; tz: string; zone: string; scheduled: boolean }) {
  // The student's own edit needs no label, quote or confidence: it is theirs.
  const mine = s.sourceType === "manual";
  const page = typeof s.evidenceLocation?.page === "number" ? (s.evidenceLocation.page as number) : null;
  const subject = typeof s.evidenceLocation?.subject === "string" ? (s.evidenceLocation.subject as string) : null;
  const href = safeHref(s.sourceUrl);
  const stated = STATED_AT[s.sourceType];
  // Pages and linked sheets are re-read on a schedule; an uploaded sheet has no link.
  const fetched = s.sourceType === "web" || s.sourceType === "github" || (s.sourceType === "schedule_table" && !!s.sourceUrl);
  return (
    <li className={cn("border-b border-line py-3 last:border-0", s.removedAt && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-2">
        <SourceIcon source={s.sourceType} small />
        <span className="text-small font-medium text-ink">{mine ? "You" : SOURCE_NAMES[s.sourceType] ?? s.sourceType}</span>
        {s.ownsDueDate && <span className="text-meta text-accent-text">sets the deadline</span>}
        {s.removedAt && <span className="text-meta text-danger">removed {fmtDate(s.removedAt, tz, { allDay: true })}</span>}
        <span className="ml-auto text-meta text-ink-3 tnum">{mine ? "edited" : fetched ? "checked" : "seen"} {relative(s.lastSeenAt)}</span>
      </div>
      {s.sourceLabel && !mine && <p className="truncate text-meta text-ink-3">{s.sourceLabel}</p>}
      {s.observedDueAt && (
        <p className="mt-1 text-small text-ink-2 tnum">
          {mine ? (scheduled ? "" : "Due ") : scheduled ? "Says " : "Says due "}{fmtDate(s.observedDueAt, s.observedAllDay ? zone : tz, { allDay: s.observedAllDay })}
          {s.observedLateDueAt ? ` · late until ${fmtDate(s.observedLateDueAt, s.observedLateAllDay ? zone : tz, { allDay: s.observedLateAllDay })}` : ""}
        </p>
      )}
      {s.evidence && !mine && <blockquote className="mt-1.5 border-l-2 border-line-strong pl-2.5 text-small leading-relaxed text-ink-2">{s.evidence}</blockquote>}
      {!mine && <p className="mt-1 text-meta text-ink-3">
        {page !== null && `Page ${page} · `}
        {subject && `Email “${subject}” · `}
        {stated && s.evidenceAt && `${stated.label} ${fmtDate(s.evidenceAt, tz, { allDay: stated.allDay })} · `}
        {fetched && !s.evidenceAt && "Edit date not published · "}
        {Math.round(s.confidence * 100)}% sure
        {href && (
          <>
            {" · "}
            <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent-text hover:underline">
              Open source
            </a>
          </>
        )}
      </p>}
    </li>
  );
}

export function TaskInspector({ id, onClose, focusField }: { id: string; onClose: () => void; focusField: "date" | "title" | "history" | null }) {
  const { tz, activeCourses, settings, savingTasks } = useAppData();
  const { data: t, error, mutate } = useApi<TaskDetailDTO>(`/api/tasks/${id}`);
  const { setDone, remove, update } = useTaskActions();
  const toast = useToast();
  const copyForAI = useCopyForAI();
  const [tab, setTab] = useState<"details" | "sources" | "history">(focusField === "history" ? "history" : "details");
  const [title, setTitle] = useState<string | null>(null);
  const [titleFor, setTitleFor] = useState(id);
  if (titleFor !== id) {
    setTitleFor(id);
    setTitle(null);
  }
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (focusField === "title" && t) titleRef.current?.focus();
  }, [focusField, t]);

  const save = async (patch: Record<string, unknown>, undo?: Record<string, unknown>, message?: string) => {
    if (!t) return false;
    try {
      await update(t, patch, { undo, message });
      await mutate();
      return true;
    } catch {
      return false; // update shows the error.
    }
  };

  const [resolving, setResolving] = useState<string | null>(null);
  const resolve = async (conflictId: string, accept: boolean) => {
    setResolving(conflictId);
    try {
      await api(`/api/conflicts/${conflictId}`, { method: "POST", json: { accept } });
      await refreshAll();
    } catch (error) {
      toast.error(error);
      await mutate();
    } finally {
      setResolving(null);
    }
  };

  const exam = t ? isExamLike(t) : false;
  // An exam or a calendar event: it starts at a time instead of being due.
  const scheduled = t ? isScheduled(t) : false;
  const pending = t?.conflicts.filter((c) => c.status === "pending") ?? [];
  const href = safeHref(t?.url);
  const offsets = t?.reminderOffsets;
  const reminderMode: "default" | "custom" | "off" = offsets === null || offsets === undefined ? "default" : offsets.length === 0 ? "off" : "custom";
  const defaults = activeCourses.find((c) => c.id === t?.course?.id)?.reminderOffsets ?? settings?.reminderOffsets ?? [];

  return (
    <Sheet open onClose={onClose} label={t ? `Task: ${t.title}` : "Task"}>
      <div className="flex items-center gap-1 border-b border-line px-3 py-2">
        {t ? (
          <Menu
            label="Course"
            align="start"
            items={[
              ...activeCourses.map((c) => ({ label: `${c.code}${c.name ? ` · ${c.name}` : ""}`, onSelect: () => save({ courseId: c.id }, { courseId: t.course?.id ?? null }, `Moved to ${c.code}`) })),
              "divider" as const,
              { label: "No course", onSelect: () => save({ courseId: null }, { courseId: t.course?.id ?? null }) },
            ]}
            trigger={(p) => (
              <button type="button" className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control px-2 text-small font-medium text-ink-2 hover:bg-subtle" {...p}>
                <CourseDot color={t.course?.color} />
                {t.course?.code ?? "No course"}
              </button>
            )}
          />
        ) : (
          <span className="px-2 text-small text-ink-3">Task</span>
        )}
        {t && (
          <Select aria-label="Type" className="h-7 w-auto border-transparent bg-transparent text-small text-ink-2 hover:border-line-strong" value={t.type} onChange={(e) => save({ type: e.target.value as TaskType }, { type: t.type })}>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        )}
        <div className="ml-auto flex items-center">
          {href && (
            <a href={href} target="_blank" rel="noreferrer noopener" className="inline-grid h-8 w-8 place-items-center rounded-control text-ink-3 hover:bg-subtle hover:text-ink" aria-label="Open on the course site" title="Open on the course site">
              <ExternalLink className="h-4 w-4" />
            </a>
          )}
          {t && (
            <Menu
              label="Task actions"
              items={[
                t.lifecycle === "active"
                  ? { label: "Mark cancelled", onSelect: () => save({ lifecycle: "cancelled" }, { lifecycle: "active" }, "Marked cancelled") }
                  : { label: "Restore (not cancelled)", onSelect: () => save({ lifecycle: "active" }) },
                { label: "Copy link", onSelect: () => navigator.clipboard?.writeText(`${window.location.origin}/tasks?task=${t.id}`).then(() => toast("Link copied")) },
                ...(!error && t.lifecycle === "active" && !isComplete(t)
                  ? [{
                      label: "Copy for AI",
                      disabled: savingTasks || resolving !== null,
                      onSelect: () => void copyForAI([{ ...t, title: title?.trim() || t.title }], { kind: "task", id: t.id }),
                    }]
                  : []),
                "divider",
                {
                  label: "Delete task",
                  danger: true,
                  onSelect: () => {
                    onClose();
                    remove([t]);
                  },
                },
              ]}
              trigger={(p) => (
                <IconButton label="More" {...p}>
                  <MoreHorizontal className="h-4 w-4" />
                </IconButton>
              )}
            />
          )}
          <IconButton label="Close (Esc)" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
      </div>

      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-5 pb-10 pt-4">
        {error && <LoadError error={error} retry={() => mutate()} />}
        {!t && !error && <Skeleton rows={4} />}
        {t && (
          <>
            <div className="flex items-start gap-3">
              <CheckCircle task={t} onToggle={() => setDone([t], t.status !== "done").then(() => mutate())} size={20} className="mt-1" />
              <textarea
                ref={titleRef}
                aria-label="Title"
                rows={1}
                value={title ?? t.title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    (e.target as HTMLTextAreaElement).blur();
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setTitle(null);
                  }
                }}
                onBlur={() => {
                  const v = (title ?? "").trim();
                  if (title !== null && v && v !== t.title) save({ title: v }, { title: t.title });
                  setTitle(null);
                }}
                className={cn("field-sizing-content min-h-[28px] w-full resize-none rounded-control bg-transparent text-[18px] font-semibold leading-[26px] text-ink outline-none focus:bg-subtle", isComplete(t) && "text-ink-3 line-through")}
              />
            </div>
            <p className="ml-8 mt-1 text-small text-ink-3">
              {t.status === "done" ? `Done by you${t.completedAt ? ` · ${fmtDate(t.completedAt, tz)}` : ""}` : isSubmitted(t) ? "Submitted" : t.lifecycle === "cancelled" ? "Cancelled" : t.lifecycle === "removed_at_source" ? "Removed at the source" : "Open"}
              {t.requirement === "optional" && " · Optional"}
            </p>

            {pending.map((c) => (
              <Note key={c.id} tone="warn" className="mt-4">
                <p className="font-medium">Sources disagree about the {FIELD_LABEL[c.field]?.toLowerCase() ?? c.field}.</p>
                <p className="mt-1 text-ink-2">
                  Now: <span className="tnum">{fmtChangeValue(c.field, c.currentValue, tz, c.currentAllDay, t.timezone)}</span> · {SOURCE_NAMES[c.sourceType ?? ""] ?? "Another source"} says <span className="tnum">{fmtChangeValue(c.field, c.proposedValue, tz, c.proposedAllDay, t.timezone)}</span>
                </p>
                {c.evidence && <p className="mt-1 text-ink-3">“{c.evidence}”</p>}
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={resolving !== null}
                    onClick={() => resolve(c.id, true)}
                  >
                    Use the new value
                  </Button>
                  <Button
                    size="sm"
                    disabled={resolving !== null}
                    onClick={() => resolve(c.id, false)}
                  >
                    Keep current
                  </Button>
                </div>
              </Note>
            ))}

            <div className="mt-5 flex gap-4 border-b border-line text-small" role="tablist">
              {(["details", "sources", "history"] as const).map((k) => (
                <button
                  key={k}
                  role="tab"
                  type="button"
                  aria-selected={tab === k}
                  onClick={() => setTab(k)}
                  className={cn("-mb-px border-b-2 pb-2 font-medium", tab === k ? "border-accent text-ink" : "border-transparent text-ink-3 hover:text-ink")}
                >
                  {{ details: "Details", sources: "Sources", history: "History" }[k]}
                  {k === "sources" && <span className="ml-1 text-ink-3 tnum"> {t.sources.length}</span>}
                  {k === "history" && t.changes.length > 0 && <span className="ml-1 text-ink-3 tnum"> {t.changes.length}</span>}
                </button>
              ))}
            </div>

            {tab === "details" && (
              <div className="mt-2">
                {scheduled && !windowStartIso(t) ? (
                  <>
                    <Row label="Starts">
                      <DateTimeEdit key={`s-${t.id}-${t.startAt ?? t.dueAt}-${t.allDay}`} label="Start" dayStart={exam} value={t.startAt ?? t.dueAt} tz={tz} dateZone={t.timezone} allDay={t.allDay} autoFocus={focusField === "date"} onCommit={(iso, allDay) => save({ startAt: iso, dueAt: iso, allDay }, { startAt: t.startAt, dueAt: t.dueAt, endAt: t.endAt, dateStatus: t.dateStatus, allDay: t.allDay }, exam ? "Exam time changed" : "Time changed")} />
                    </Row>
                    <Row label="Ends">
                      <DateTimeEdit key={`e-${t.id}-${t.endAt}`} label="End" timeRequired value={t.endAt} tz={tz} allDay={false} allowClear onCommit={(iso) => save({ endAt: iso }, { endAt: t.endAt })} />
                      {t.dateText && t.dateStatus !== "confirmed" && <p className="mt-1 text-meta text-ink-3">Source says: “{t.dateText}”</p>}
                    </Row>
                  </>
                ) : (
                  <Row label={exam ? "Date" : "Due"}>
                    <DateTimeEdit
                      key={`d-${t.id}-${t.dueAt}-${t.allDay}`}
                      label={exam ? "Date" : "Due"}
                      value={t.dueAt}
                      // A date-only deadline is edited on its own calendar day (see eventDateTime).
                      tz={tz}
                      dateZone={t.timezone}
                      dayStart={exam}
                      allDay={t.allDay}
                      allowClear
                      autoFocus={focusField === "date"}
                      onCommit={(iso, allDay) => save(exam ? { startAt: iso, dueAt: iso, allDay } : { dueAt: iso, allDay }, { dueAt: t.dueAt, allDay: t.allDay, startAt: t.startAt, endAt: t.endAt, dateStatus: t.dateStatus }, !iso ? "Date removed" : exam ? "Exam time changed" : `Due ${fmtDate(iso, allDay && t.timezone ? t.timezone : tz, { allDay })}`)}
                    />
                    {t.dateStatus === "time_assumed" && t.allDay && <p className="mt-1 text-meta text-ink-3">No time given · treated as 11:59 PM</p>}
                    {t.dateText && t.dateStatus !== "confirmed" && <p className="mt-1 text-meta text-ink-3">Source says: “{t.dateText}”</p>}
                  </Row>
                )}
                {!scheduled && (
                  <Row label="Late until">
                    <DateTimeEdit key={`l-${t.id}-${t.lateDueAt}-${t.lateAllDay}`} label="Late deadline" value={t.lateDueAt} tz={tz} dateZone={t.timezone} allDay={t.lateAllDay} allowClear onCommit={(iso, allDay) => save({ lateDueAt: iso, lateAllDay: allDay }, { lateDueAt: t.lateDueAt, lateAllDay: t.lateAllDay })} />
                  </Row>
                )}
                {eventIso(t) ? <Row label="Reminders">
                  <Segmented
                    size="sm"
                    label="Reminders for this task"
                    value={reminderMode}
                    onChange={(v) => save({ reminderOffsets: v === "default" ? null : v === "off" ? [] : defaults.length ? defaults : [1440, 60] })}
                    options={[
                      { value: "default", label: t.course ? "Course default" : "Default" },
                      { value: "custom", label: "Custom" },
                      { value: "off", label: "Off" },
                    ]}
                  />
                  {reminderMode === "custom" && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {REMINDER_CHOICES.map((r) => {
                        const on = offsets!.includes(r.m);
                        return (
                          <button
                            key={r.m}
                            type="button"
                            aria-pressed={on}
                            onClick={() => save({ reminderOffsets: on ? offsets!.filter((x) => x !== r.m) : [...offsets!, r.m] })}
                            className={cn("h-7 rounded-control border px-2 text-small tnum pointer-coarse:h-9", on ? "border-accent bg-accent-soft text-accent-text" : "border-line-strong text-ink-2 hover:bg-subtle")}
                          >
                            {r.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {reminderMode === "default" && <p className="mt-1 text-meta text-ink-3 tnum">{defaults.length ? `Before: ${defaults.map((m) => REMINDER_CHOICES.find((r) => r.m === m)?.label ?? `${m} min`).join(", ")}` : "No default reminders"}</p>}
                </Row> : <Row label="Reminders"><span className="text-small text-ink-2">Needs a date</span></Row>}
                {t.course && (
                  <Row label="Course">
                    <Link href={`/courses/${t.course.id}`} className="group block py-1.5 text-body text-ink">
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium group-hover:underline">
                        <CourseDot color={t.course.color} />
                        {t.course.code}
                      </span>
                      {t.course.name && <span className="block text-small text-ink-3">{t.course.name}</span>}
                    </Link>
                  </Row>
                )}
                {t.description && (
                  <Row label="Notes">
                    <p className="whitespace-pre-line pt-1.5 text-small leading-relaxed text-ink-2">{t.description}</p>
                  </Row>
                )}
              </div>
            )}

            {tab === "sources" && (
              <ul className="mt-1">
                {t.sources.length === 0 && <li className="py-6 text-small text-ink-3">Added by you.</li>}
                {t.sources.map((s) => (
                  <SourceItem key={s.id} s={s} tz={tz} zone={t.timezone} scheduled={scheduled} />
                ))}
              </ul>
            )}

            {tab === "history" && (
              <ol className="mt-1">
                {t.changes.length === 0 && <li className="py-6 text-small text-ink-3">No changes</li>}
                {t.changes.map((c) => (
                  <li key={c.id} className="border-b border-line py-2.5 text-small last:border-0">
                    <p className="text-ink">
                      <span className="font-medium">{FIELD_LABEL[c.field] ?? c.field}</span>{" "}
                      <span className="text-ink-2 tnum">
                        {fmtChangeValue(c.field, c.oldValue, tz, c.oldAllDay, t.timezone)} → {fmtChangeValue(c.field, c.newValue, tz, c.newAllDay, t.timezone)}
                      </span>
                    </p>
                    <p className="text-meta text-ink-3">
                      {c.kind === "user" ? "You" : SOURCE_NAMES[c.sourceType ?? ""] ?? c.kind} · {fmtDate(c.changedAt, tz)}
                    </p>
                    {c.evidence && c.kind !== "user" && <p className="mt-0.5 text-meta text-ink-3">“{c.evidence}”</p>}
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
