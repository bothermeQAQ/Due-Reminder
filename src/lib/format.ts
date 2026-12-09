import { DateTime } from "luxon";
import type { DateStatus, TaskDTO, TaskType } from "./types";

export const TYPE_LABELS: Record<TaskType, string> = {
  assignment: "Assignment",
  homework: "Homework",
  quiz: "Quiz",
  exam: "Exam",
  midterm: "Midterm",
  final: "Final exam",
  project: "Project",
  presentation: "Presentation",
  paper: "Paper",
  reading: "Reading",
  lab: "Lab",
  discussion: "Discussion",
  other: "Other",
};

export const SOURCE_NAMES: Record<string, string> = {
  canvas_ics: "Canvas feed",
  canvas_api: "Canvas API",
  gradescope_import: "Gradescope page",
  gradescope_email: "Gradescope email",
  gmail: "Gmail",
  email_file: "Email file",
  email_text: "Pasted email",
  schedule_table: "Schedule spreadsheet",
  class_post: "Class announcement",
  syllabus_pdf: "Syllabus PDF",
  syllabus_text: "Syllabus text",
  web: "Website",
  github: "GitHub",
  manual: "Manual",
  demo: "Sample",
};

export const DATE_STATUS_LABEL: Record<DateStatus, string> = {
  confirmed: "Confirmed",
  time_assumed: "Time not stated",
  derived: "Derived — check",
  week_only: "Week only",
  tbd: "TBD",
};

export function isExam(t: Pick<TaskDTO, "type" | "startAt">) {
  return ["exam", "midterm", "final"].includes(t.type) || (t.type === "quiz" && !!t.startAt);
}

export function dt(iso: string | null | undefined, tz: string) {
  return iso ? DateTime.fromISO(iso, { zone: tz }) : null;
}

export function fmtDate(iso: string | null | undefined, tz: string, opts: { allDay?: boolean; withYear?: boolean } = {}) {
  const d = dt(iso, tz);
  if (!d) return "—";
  const year = opts.withYear || d.year !== DateTime.now().setZone(tz).year ? ", yyyy" : "";
  return opts.allDay ? d.toFormat(`ccc LLL d${year}`) : d.toFormat(`ccc LLL d${year}, h:mm a`);
}

export function fmtTime(iso: string | null | undefined, tz: string) {
  const d = dt(iso, tz);
  return d ? d.toFormat("h:mm a") : "";
}

export function relative(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(ms);
  const m = Math.round(abs / 60000);
  const h = Math.round(abs / 3600000);
  const d = Math.round(abs / 86400000);
  if (m < 1) return "just now";
  const s = m < 60 ? `${m} min` : h < 36 ? `${h} h` : `${d} days`;
  return ms >= 0 ? `in ${s}` : `${s} ago`;
}

export function taskWhen(t: TaskDTO, tz: string): string {
  if (isExam(t) && t.startAt) return `${fmtDate(t.startAt, tz, { allDay: t.allDay })}${t.endAt ? `–${fmtTime(t.endAt, tz)}` : ""}`;
  if (t.dueAt) return fmtDate(t.dueAt, tz, { allDay: t.allDay });
  if (t.startAt && t.endAt) return `${t.dateText ?? "Window"}: ${fmtDate(t.startAt, tz, { allDay: true })} – ${fmtDate(t.endAt, tz, { allDay: true })}`;
  return t.dateText ?? "Date TBD";
}

/** A stated clock uses the account zone. A date alone uses the course day. */
export function editedDeadlineIso(day: string, time: string, accountZone: string, courseZone: string, dayStart = false): string | null {
  if (!day) return null;
  const at = DateTime.fromISO(`${day}T${time || (dayStart ? "00:00" : "23:59")}`, { zone: time ? accountZone : courseZone });
  return at.isValid ? at.toUTC().toISO() : null;
}

export function reviewWarnings(dateLine: string, warnings: string[]) {
  return dateLine === "TBD" ? warnings.filter(w => w !== "Date marked TBD/TBA in the source.") : warnings;
}

export function isoToLocalInput(iso: string | null | undefined, tz: string): string {
  const d = dt(iso, tz);
  return d ? d.toFormat("yyyy-LL-dd'T'HH:mm") : "";
}

/**
 * A changed or disputed value. A deadline that is a date with no time (allDay) is named by its day in
 * `zone`, the task's own, and never with the end-of-day time it is stored at.
 */
export function fmtChangeValue(field: string, v: string | null, tz: string, allDay = false, zone?: string | null) {
  if (v === null) return field.endsWith("_at") ? "no date" : "none";
  if (field.endsWith("_at") || /^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDate(v, allDay && zone ? zone : tz, { allDay });
  return v.replace(/_/g, " ");
}

/** Every IANA zone this browser knows, always including `current` (some browsers leave out "UTC"). */
export function timeZoneOptions(current: string): string[] {
  const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return all.includes(current) ? all : [current, ...all];
}
