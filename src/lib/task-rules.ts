/**
 * The single source of truth for task state rules, shared by server and client (pure, no I/O).
 *  - complete: you marked it done, or a platform says it was submitted/graded/excused
 *  - overdue: past due, not complete, and still actionable — due within the last 14 days or its
 *    late window is still open. Older past items with unknown status are "past", not overdue
 *    (typical after importing a course site mid-term), and never trigger alerts.
 */
export interface TaskLike {
  type: string;
  status: string;
  submissionStatus: string;
  lifecycle: string;
  dueAt: string | Date | null;
  lateDueAt: string | Date | null;
  startAt: string | Date | null;
  endAt?: string | Date | null;
  dateStatus?: string;
}

export const OVERDUE_WINDOW_DAYS = 14;
const EXAM_TYPES = ["exam", "midterm", "final"];

const ms = (d: string | Date | null) => (d == null ? null : typeof d === "string" ? Date.parse(d) : d.getTime());

export function isSubmitted(t: Pick<TaskLike, "submissionStatus">): boolean {
  return ["submitted", "graded", "excused"].includes(t.submissionStatus);
}

export function isComplete(t: Pick<TaskLike, "status" | "submissionStatus">): boolean {
  return t.status === "done" || isSubmitted(t);
}

export function isExamLike(t: Pick<TaskLike, "type" | "startAt">): boolean {
  return EXAM_TYPES.includes(t.type) || (t.type === "quiz" && !!t.startAt);
}

/**
 * A lecture, meeting or other calendar event: it happens at a time and nothing is due. Stored like a
 * scheduled exam, with its start as both startAt and dueAt. Work with a window ("opens Monday, closes
 * Wednesday") starts before it is due, so it stays a deadline.
 */
export function isEvent(t: Pick<TaskLike, "type" | "startAt" | "dueAt" | "dateStatus">): boolean {
  const start = ms(t.startAt);
  return !isExamLike(t) && t.dateStatus !== "week_only" && start !== null && start === ms(t.dueAt);
}

/** Exams and events: they start, they aren't due, and they are never overdue. */
export function isScheduled(t: Pick<TaskLike, "type" | "startAt" | "dueAt" | "dateStatus">): boolean {
  return isExamLike(t) || isEvent(t);
}

/**
 * The moment that matters: exam start for exams, due time for everything else. A week the source
 * gives instead of a day ("Finals week") has none: its start is not the exam's.
 */
export function eventTime(t: Pick<TaskLike, "type" | "startAt" | "dueAt" | "dateStatus">): number | null {
  if (t.dateStatus === "week_only") return null;
  return isExamLike(t) ? ms(t.startAt) ?? ms(t.dueAt) : ms(t.dueAt);
}

export function isOverdue(t: TaskLike, now = Date.now()): boolean {
  if (t.lifecycle !== "active" || isComplete(t) || isScheduled(t)) return false;
  const due = ms(t.dueAt);
  if (due === null || due >= now) return false;
  const late = ms(t.lateDueAt);
  if (late !== null && late > now) return true;
  return now - due <= OVERDUE_WINDOW_DAYS * 86_400_000;
}

/**
 * The range the source gives instead of a day ("Week 5", "finals week"): when it ends. Not a deadline:
 * nothing is overdue at the end of a week the source didn't give a day in.
 */
export function windowEnd(t: Pick<TaskLike, "type" | "startAt" | "dueAt" | "endAt" | "dateStatus">): number | null {
  return (t.dateStatus === "week_only" || !isExamLike(t)) && t.dueAt == null && t.startAt != null && t.endAt != null ? ms(t.endAt) : null;
}

/** Past due, not complete, but too old to be actionable; or a week or range that has ended. */
export function isStalePast(t: TaskLike, now = Date.now()): boolean {
  if (t.lifecycle !== "active" || isComplete(t)) return false;
  const at = eventTime(t) ?? windowEnd(t);
  return at !== null && at < now && !isOverdue(t, now);
}

export function isOpen(t: TaskLike): boolean {
  return t.lifecycle === "active" && !isComplete(t);
}
