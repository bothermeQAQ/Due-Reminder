/** Presentation helpers for tasks: urgency, human due labels and date buckets. Pure (pass `now`). */
import { DateTime } from "luxon";
import { isExam } from "./format";
import type { TaskDTO } from "./types";

export type Tone = "overdue" | "soon" | "today" | "normal" | "muted" | "done";

export const isDone = (t: TaskDTO) => t.status === "done" || ["submitted", "graded", "excused"].includes(t.submissionStatus);

export function eventAt(t: TaskDTO): string | null {
  return isExam(t) ? t.startAt ?? t.dueAt : t.dueAt;
}

export function urgency(t: TaskDTO, now: number): Tone {
  if (isDone(t)) return "done";
  if (t.lifecycle !== "active") return "muted";
  const at = eventAt(t);
  if (!at) return "muted";
  const ms = new Date(at).getTime() - now;
  if (ms < 0) return "overdue";
  if (ms < 24 * 3600e3) return "today";
  if (ms < 72 * 3600e3) return "soon";
  return "normal";
}

export const TONE_CLASS: Record<Tone, string> = {
  overdue: "text-red-600",
  today: "text-amber-600",
  soon: "text-amber-600",
  normal: "text-slate-700",
  muted: "text-slate-400",
  done: "text-slate-400",
};

/** "Today · 11:59 PM", "Tomorrow · 5:00 PM", "Sat, Nov 28 · 5:00 PM", "Week 5 (no day yet)". */
export function dueLabel(t: TaskDTO, tz: string, now: number): { primary: string; secondary: string } {
  const at = eventAt(t);
  if (!at) {
    if (t.startAt && t.endAt) {
      const s = DateTime.fromISO(t.startAt, { zone: tz });
      const e = DateTime.fromISO(t.endAt, { zone: tz });
      return { primary: t.dateText ?? "Window", secondary: `${s.toFormat("LLL d")} – ${e.toFormat("LLL d")}` };
    }
    return { primary: t.dateText ?? "Date TBD", secondary: "no date yet" };
  }
  const d = DateTime.fromISO(at, { zone: tz });
  const today = DateTime.fromMillis(now, { zone: tz }).startOf("day");
  const days = Math.round(d.startOf("day").diff(today, "days").days);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : Math.abs(days) < 7 && days > 0 ? d.toFormat("cccc") : d.toFormat(d.year === today.year ? "ccc, LLL d" : "LLL d, yyyy");
  const time = t.allDay ? "" : d.toFormat("h:mm a");
  const end = isExam(t) && t.endAt && !t.allDay ? `–${DateTime.fromISO(t.endAt, { zone: tz }).toFormat("h:mm a")}` : "";
  const ms = d.toMillis() - now;
  const abs = Math.abs(ms);
  const rel = abs < 3600e3 ? `${Math.max(1, Math.round(abs / 60000))} min` : abs < 48 * 3600e3 ? `${Math.round(abs / 3600e3)} h` : `${Math.round(abs / 86400e3)} days`;
  return { primary: time ? `${day} · ${time}${end}` : day, secondary: isDone(t) ? "" : ms >= 0 ? `in ${rel}` : `${rel} ago` };
}

export type Bucket = "overdue" | "today" | "tomorrow" | "week" | "next" | "later" | "nodate" | "done" | "past";
export const BUCKET_LABEL: Record<Bucket, string> = {
  overdue: "Overdue",
  today: "Today",
  tomorrow: "Tomorrow",
  week: "This week",
  next: "Next week",
  later: "Later",
  nodate: "No date yet",
  done: "Done",
  past: "Past",
};

export function bucketOf(t: TaskDTO, tz: string, now: number): Bucket {
  const at = eventAt(t);
  if (isDone(t)) return "done";
  if (!at) return "nodate";
  const d = DateTime.fromISO(at, { zone: tz });
  if (d.toMillis() < now) return t.lifecycle === "active" ? "overdue" : "past";
  const today = DateTime.fromMillis(now, { zone: tz }).startOf("day");
  const days = Math.floor(d.startOf("day").diff(today, "days").days);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  const weekEnd = today.endOf("week");
  if (d <= weekEnd) return "week";
  if (d <= weekEnd.plus({ weeks: 1 })) return "next";
  return "later";
}

export function groupByBucket(list: TaskDTO[], tz: string, now: number): Array<{ bucket: Bucket; items: TaskDTO[] }> {
  const order: Bucket[] = ["overdue", "today", "tomorrow", "week", "next", "later", "nodate", "past", "done"];
  const m = new Map<Bucket, TaskDTO[]>();
  for (const t of list) {
    const b = bucketOf(t, tz, now);
    m.set(b, [...(m.get(b) ?? []), t]);
  }
  return order.filter((b) => m.has(b)).map((bucket) => ({ bucket, items: m.get(bucket)! }));
}
