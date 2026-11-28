/**
 * Quick add: one line of natural language → a task draft.
 *
 *   "HW 5 dsc190 fri 11:59pm"          → Homework "HW 5", DSC 190, this Friday 11:59 PM
 *   "Midterm 2 CSE 100 Dec 3 7pm"       → Midterm, CSE 100, Dec 3 7:00 PM
 *   "read ch 4 week 6 tue"              → Reading, Tuesday of week 6 (term calendar)
 *
 * Everything is deterministic (the same date rules as imports). The UI shows which words were
 * understood as the date and the course, so nothing is guessed silently.
 */
import { DateTime } from "luxon";
import { findDates, findWeekRefs, normalizeDateText, weekdayInWeek, type DateContext } from "./dates";
import { inferType, normalizeCourseCode } from "./normalize";
import type { TaskType, TermInfo } from "./types";

export interface QuickAddCourse {
  id: string;
  code: string;
  name: string | null;
  aliases: string[];
}

export interface QuickAddSpan {
  start: number;
  end: number;
  kind: "date" | "course";
}

export interface QuickAddResult {
  /** The input after whitespace/punctuation normalisation; `spans` index into this. */
  text: string;
  title: string;
  type: TaskType;
  courseId: string | null;
  /** A course code that was typed but isn't one of the user's courses yet. */
  unknownCourseCode: string | null;
  dueAt: string | null;
  allDay: boolean;
  dateText: string | null;
  spans: QuickAddSpan[];
  warnings: string[];
}

const CONNECTORS = /(?:^|\s)(?:due|by|on|at|before|for)\s*$/i;

function compact(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findCourse(text: string, courses: QuickAddCourse[]): { course: QuickAddCourse | null; code: string | null; start: number; end: number } | null {
  // Explicit "#dsc190" first, then any of the user's course codes / aliases, then any code-like token.
  const tokens = [...text.matchAll(/#?[A-Za-z]{2,5}[\s_-]?\d{1,3}[A-Za-z]{0,2}\b/g)];
  for (const m of tokens) {
    const raw = m[0];
    const code = normalizeCourseCode(raw.replace(/^#/, ""));
    if (!code) continue;
    const c = courses.find((x) => compact(x.code) === compact(code) || x.aliases.some((a) => compact(a) === compact(code)));
    // Don't treat assignment names ("HW 5", "PA 2", "Lab 3") as course codes.
    if (!c && /^(hw|pa|ps|mp|lab|quiz|week|wk|ch|exam|project|proj|part|unit|test|pset|q|a)$/i.test(code.split(" ")[0])) continue;
    if (c || raw.startsWith("#")) return { course: c ?? null, code: c ? null : code, start: m.index!, end: m.index! + raw.length };
  }
  return null;
}

export function parseQuickAdd(input: string, opts: { timezone: string; now?: Date; term?: TermInfo | null; courses: QuickAddCourse[] }): QuickAddResult {
  const text = normalizeDateText(input.replace(/\s+/g, " ").trim().slice(0, 300)).trim();
  const ref = DateTime.fromJSDate(opts.now ?? new Date(), { zone: opts.timezone });
  const ctx: DateContext = { reference: ref, timezone: opts.timezone, term: opts.term ?? null };
  const spans: QuickAddSpan[] = [];
  const warnings: string[] = [];

  const course = findCourse(text, opts.courses);
  if (course) spans.push({ start: course.start, end: course.end, kind: "course" });

  let dueAt: DateTime | null = null;
  let allDay = false;
  let dateText: string | null = null;
  const overlaps = (s: number, e: number) => spans.some((x) => s < x.end && e > x.start);

  const week = findWeekRefs(text).find((w) => w.weekday !== null && !overlaps(w.index, w.index + w.text.length));
  const weekAt = week ? weekdayInWeek(week.week, week.weekday!, ctx) : null;
  if (week && weekAt) {
    // "week 6 tue" names a specific day of the term; it wins over the bare weekday inside it.
    dueAt = weekAt;
    allDay = true;
    dateText = week.text;
    spans.push({ start: week.index, end: week.index + week.text.length, kind: "date" });
  } else {
    if (week) warnings.push("Set the term's first week in Settings to use “week N”.");
    const d = findDates(text, ctx).find((x) => !overlaps(x.index, x.index + x.text.length));
    if (d) {
      dueAt = d.at;
      allDay = !d.hasTime;
      dateText = d.text;
      spans.push({ start: d.index, end: d.index + d.text.length, kind: "date" });
      warnings.push(...d.warnings);
      // A day without a time means "that day" — the usual 11:59 PM deadline.
      if (!d.hasTime) dueAt = dueAt.set({ hour: 23, minute: 59 });
    }
  }

  // Title = the text without the recognised parts and dangling connectors ("due", "by", "at").
  let title = "";
  let cursor = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    title += text.slice(cursor, s.start).replace(CONNECTORS, " ") + " ";
    cursor = s.end;
  }
  title += text.slice(cursor);
  title = title.replace(/\s+/g, " ").replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "").replace(CONNECTORS, "").trim();
  if (!title) title = text;

  if (course?.code) warnings.push(`${course.code} isn't one of your courses yet — it will be added.`);
  return {
    text,
    title,
    type: inferType(title),
    courseId: course?.course?.id ?? null,
    unknownCourseCode: course?.code ?? null,
    dueAt: dueAt && dueAt.isValid ? dueAt.toUTC().toISO({ suppressMilliseconds: true }) : null,
    allDay,
    dateText,
    spans: spans.sort((a, b) => a.start - b.start),
    warnings,
  };
}
