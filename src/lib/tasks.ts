/** Presentation helpers for tasks: tone, due labels, grouping. Pure (pass `now`). Rules come from task-rules. */
import { DateTime } from "luxon";
import { eventTime, isComplete, isEvent, isExamLike, isOverdue, isScheduled, isStalePast, isSubmitted, windowEnd } from "./task-rules";
import type { TaskDTO, TermDTO } from "./types";

export { isComplete, isEvent, isExamLike, isOverdue, isScheduled, isStalePast, isSubmitted, windowEnd };

export type Tone = "overdue" | "soon" | "exam" | "normal" | "done" | "past" | "inactive";

const H = 3600_000;

/**
 * Date-only items (a syllabus "due Dec 5") keep the calendar day they were given in the zone they were
 * imported in. Shown in the user's current zone as the same day, so changing time zones never moves a
 * date-only deadline to the neighbouring day.
 */
export function eventDateTime(t: Pick<TaskDTO, "allDay" | "timezone">, iso: string, tz: string): DateTime {
  if (t.allDay && t.timezone && t.timezone !== tz) {
    const own = DateTime.fromISO(iso, { zone: t.timezone });
    if (own.isValid) return own.setZone(tz, { keepLocalTime: true });
  }
  return DateTime.fromISO(iso, { zone: tz });
}

/** As eventTime: none for a week given instead of a day. */
export function eventIso(t: TaskDTO): string | null {
  if (t.dateStatus === "week_only") return null;
  return isExamLike(t) ? t.startAt ?? t.dueAt : t.dueAt;
}

/** What a calendar event is called: from its own title or type, and "Event" when neither says. */
export function eventLabel(t: Pick<TaskDTO, "type" | "title">): string {
  if (/\blectures?\b/i.test(t.title)) return "Lecture";
  if (/\bmeetings?\b/i.test(t.title)) return "Meeting";
  return t.type === "lab" ? "Lab" : t.type === "discussion" ? "Discussion" : t.type === "presentation" ? "Presentation" : "Event";
}

/** The start of the week or range a task is given instead of a day ("Week 5"); null for anything else. */
export function windowStartIso(t: TaskDTO): string | null {
  return windowEnd(t) !== null ? t.startAt : null;
}

/** Shown today or later (by the day it is shown on, in the account's zone). Undated tasks count too, and a week that hasn't ended. */
export function shownFromToday(t: TaskDTO, tz: string, now: number): boolean {
  const end = windowEnd(t);
  if (end !== null) return eventDateTime(t, t.endAt!, tz).toMillis() >= DateTime.fromMillis(now, { zone: tz }).startOf("day").toMillis();
  const at = eventIso(t);
  return at === null || eventDateTime(t, at, tz).toMillis() >= DateTime.fromMillis(now, { zone: tz }).startOf("day").toMillis();
}

export function tone(t: TaskDTO, now: number): Tone {
  if (t.lifecycle !== "active") return "inactive";
  if (isComplete(t)) return "done";
  if (isOverdue(t, now)) return "overdue";
  if (isStalePast(t, now)) return "past";
  if (isExamLike(t)) return "exam";
  const at = eventTime(t);
  if (at !== null && at - now < 48 * H) return "soon";
  return "normal";
}

export const TONE_TEXT: Record<Tone, string> = {
  overdue: "text-danger",
  soon: "text-accent-text",
  exam: "text-exam",
  normal: "text-ink-2",
  done: "text-ink-3",
  past: "text-ink-3",
  inactive: "text-ink-3",
};

function dayName(d: DateTime, today: DateTime): string {
  const days = Math.round(d.startOf("day").diff(today, "days").days);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return d.toFormat("cccc");
  return d.toFormat(d.year === today.year ? "ccc LLL d" : "LLL d, yyyy");
}

/**
 * The right-hand label of a row.
 *  - `day`: "Today", "Tomorrow", "Friday", "Dec 12"
 *  - `time`: "11:59 PM", "7:00–9:00 PM" for exams and events, "" when the source gave no time
 */
export function dueParts(t: TaskDTO, tz: string, now: number): { day: string; time: string; noTime: boolean } {
  const at = eventIso(t);
  if (!at) {
    if (t.startAt && t.endAt) {
      const s = eventDateTime(t, t.startAt, tz);
      const e = eventDateTime(t, t.endAt, tz);
      return { day: t.dateText ?? `${s.toFormat("LLL d")} – ${e.toFormat("LLL d")}`, time: "", noTime: true };
    }
    return { day: t.dateText ?? "No date", time: "", noTime: true };
  }
  const d = eventDateTime(t, at, tz);
  const today = DateTime.fromMillis(now, { zone: tz }).startOf("day");
  const day = dayName(d, today);
  if (t.allDay) return { day, time: "", noTime: true };
  const fmt = (x: DateTime) => x.toFormat(x.minute ? "h:mm a" : "h a");
  if (isScheduled(t) && t.endAt) {
    const e = DateTime.fromISO(t.endAt, { zone: tz });
    const sameHalf = d.toFormat("a") === e.toFormat("a");
    return { day, time: `${sameHalf ? d.toFormat(d.minute ? "h:mm" : "h") : fmt(d)}–${fmt(e)}`, noTime: false };
  }
  return { day, time: d.toFormat("h:mm a"), noTime: false };
}

/** A one-line exception note, or null: "Overdue", "Late until Sun 11:59 PM", "Moved from Fri Dec 4". */
export function exceptionNote(t: TaskDTO, tz: string, now: number): { text: string; tone: "danger" | "warn" | "exam" | "accent" | "plain" } | null {
  if (t.lifecycle === "cancelled") return { text: "Cancelled", tone: "plain" };
  if (t.lifecycle === "removed_at_source") return { text: "Removed at the source", tone: "plain" };
  if (t.pendingConflicts > 0) return { text: "Sources disagree", tone: "warn" };
  const at = eventTime(t);
  if (!isComplete(t) && isOverdue(t, now) && at !== null) {
    if (t.lateDueAt && Date.parse(t.lateDueAt) > now) return { text: `Late until ${DateTime.fromISO(t.lateDueAt, { zone: t.lateAllDay && t.timezone ? t.timezone : tz }).toFormat(t.lateAllDay ? "ccc" : "ccc h:mm a")}`, tone: "danger" };
    return { text: "Overdue", tone: "danger" };
  }
  if (t.recentChange && t.recentChange.field === "due_at" && t.recentChange.from) {
    const from = DateTime.fromISO(t.recentChange.from, { zone: t.recentChange.fromAllDay && t.timezone ? t.timezone : tz });
    return { text: `Moved from ${from.toFormat("ccc LLL d")}`, tone: "warn" };
  }
  if (!isComplete(t) && t.lateDueAt && at !== null && at > now) return { text: `Late OK until ${DateTime.fromISO(t.lateDueAt, { zone: t.lateAllDay && t.timezone ? t.timezone : tz }).toFormat("ccc LLL d")}`, tone: "plain" };
  if (t.dateStatus === "week_only") return { text: "Day not announced", tone: "plain" };
  if (t.dateStatus === "derived") return { text: "Date inferred", tone: "plain" };
  return null;
}

// ───────────────────────────── grouping ─────────────────────────────

export interface Group<T = TaskDTO> {
  key: string;
  label: string;
  sub?: string;
  tone?: "danger" | "exam" | "warn";
  items: T[];
  /** Under a week heading, its last moment: a week-only task inside it needs no range of its own. */
  weekEnd?: number;
}

const byTime = (a: TaskDTO, b: TaskDTO) => (eventTime(a) ?? Infinity) - (eventTime(b) ?? Infinity) || a.title.localeCompare(b.title);

/** By calendar day, labelled "Today", "Tomorrow", "Friday · Nov 27", "Mon Dec 7". */
export function groupByDay(list: TaskDTO[], tz: string, now: number): Group[] {
  const today = DateTime.fromMillis(now, { zone: tz }).startOf("day");
  const m = new Map<string, TaskDTO[]>();
  const nodate: TaskDTO[] = [];
  for (const t of [...list].sort(byTime)) {
    const at = eventIso(t);
    if (!at) {
      nodate.push(t);
      continue;
    }
    const k = eventDateTime(t, at, tz).toISODate()!;
    m.set(k, [...(m.get(k) ?? []), t]);
  }
  const groups: Group[] = [...m.entries()].map(([k, items]) => {
    const d = DateTime.fromISO(k, { zone: tz });
    const days = Math.round(d.diff(today, "days").days);
    const label = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : d.toFormat("cccc");
    return { key: k, label, sub: d.toFormat(d.year === today.year ? "LLL d" : "LLL d, yyyy"), items };
  });
  if (nodate.length) groups.push({ key: "nodate", label: "No date yet", items: nodate });
  return groups;
}

export interface TermWeeks {
  week1Start: DateTime | null;
  finalsStart: DateTime | null;
  finalsEnd: DateTime | null;
  endDate: DateTime | null;
}

export function termWeeks(term: TermDTO | null | undefined, tz: string): TermWeeks {
  const d = (s: string | null | undefined) => (s ? DateTime.fromISO(s, { zone: term?.timezone ?? tz }).setZone(tz, { keepLocalTime: true }) : null);
  return { week1Start: d(term?.week1Start), finalsStart: d(term?.finalsStart), finalsEnd: d(term?.finalsEnd), endDate: d(term?.endDate) };
}

/** Academic week label for a date: "Week 10", "Finals week", or null outside the term. */
export function academicWeek(date: DateTime, w: TermWeeks): { label: string; index: number } | null {
  if (w.finalsStart && w.finalsEnd && date >= w.finalsStart.startOf("day") && date <= w.finalsEnd.endOf("day")) return { label: "Finals week", index: 100 };
  if (!w.week1Start) return null;
  const n = Math.floor(date.startOf("day").diff(w.week1Start.startOf("day"), "days").days / 7) + 1;
  if (n < 0 || n > 11) return null;
  return { label: `Week ${n}`, index: n };
}

/**
 * Upcoming view: by academic week ("Week 10 · Nov 30 – Dec 6"). Without a term calendar, weeks are
 * plain calendar weeks starting Monday ("Nov 30 – Dec 6").
 */
export function groupByWeek(list: TaskDTO[], tz: string, now: number, w: TermWeeks): Group[] {
  const today = DateTime.fromMillis(now, { zone: tz }).startOf("day");
  const m = new Map<string, { start: DateTime; items: TaskDTO[]; finals: boolean }>();
  const nodate: TaskDTO[] = [];
  for (const t of [...list].sort(byTime)) {
    // A week the source gives instead of a day goes in that week.
    const at = eventIso(t) ?? windowStartIso(t);
    if (!at) {
      nodate.push(t);
      continue;
    }
    const d = eventDateTime(t, at, tz);
    const inFinals = !!(w.finalsStart && w.finalsEnd && d >= w.finalsStart.startOf("day") && d <= w.finalsEnd.endOf("day"));
    const start = inFinals ? w.finalsStart!.startOf("day") : w.week1Start ? w.week1Start.startOf("day").plus({ weeks: Math.floor(d.startOf("day").diff(w.week1Start.startOf("day"), "days").days / 7) }) : d.startOf("week");
    const k = `${inFinals ? "F" : "W"}${start.toISODate()}`;
    const g = m.get(k) ?? { start, items: [], finals: inFinals };
    g.items.push(t);
    m.set(k, g);
  }
  const groups: Group[] = [...m.entries()]
    .sort((a, b) => a[1].start.toMillis() - b[1].start.toMillis())
    .map(([k, g]) => {
      const end = g.finals && w.finalsEnd ? w.finalsEnd : g.start.plus({ days: 6 });
      const range = `${g.start.toFormat("LLL d")} – ${end.toFormat(end.month === g.start.month ? "d" : "LLL d")}`;
      const aw = g.finals ? { label: "Finals week" } : academicWeek(g.start, w);
      const isThis = today >= g.start && today <= end.endOf("day");
      const label = aw ? aw.label : isThis ? "This week" : g.start <= today.plus({ weeks: 1 }).endOf("week") && g.start > today ? "Next week" : range;
      return { key: k, label: isThis && aw ? `${aw.label} · this week` : label, sub: aw || isThis ? range : undefined, tone: g.finals ? ("exam" as const) : undefined, items: g.items, weekEnd: end.endOf("day").toMillis() };
    });
  if (nodate.length) groups.push({ key: "nodate", label: "No date yet", items: nodate });
  return groups;
}

export function groupByCourse(list: TaskDTO[]): Group[] {
  const m = new Map<string, Group>();
  for (const t of [...list].sort(byTime)) {
    const k = t.course?.id ?? "none";
    const g = m.get(k) ?? { key: k, label: t.course?.code ?? "No course", sub: t.course?.name ?? undefined, items: [] };
    g.items.push(t);
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => (a.key === "none" ? 1 : b.key === "none" ? -1 : a.label.localeCompare(b.label)));
}

export function sortByTime(list: TaskDTO[]): TaskDTO[] {
  return [...list].sort(byTime);
}
