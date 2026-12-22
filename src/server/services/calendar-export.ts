/**
 * Calendar export (ICS). One VEVENT per active task with a date: deadlines as a point in time
 * (DTSTART = DTEND, the convention Canvas' own feed uses), exams and events with their real start/end, and
 * date-only items as all-day events. Archived courses, cancelled and deleted tasks are left out.
 * Completed items stay, prefixed with "✓", so the calendar doubles as a record.
 */
import ICAL from "ical.js";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, tasks, userSettings, users } from "../db/schema";
import { ApiError } from "../errors";
import { isComplete, isExamLike, isScheduled, windowEnd } from "@/lib/task-rules";

const TYPE_LABEL: Record<string, string> = { homework: "Homework", assignment: "Assignment", quiz: "Quiz", exam: "Exam", midterm: "Midterm", final: "Final exam", project: "Project", presentation: "Presentation", paper: "Paper", reading: "Reading", lab: "Lab", discussion: "Discussion", other: "Task" };

function icalTime(d: Date): ICAL.Time {
  return ICAL.Time.fromJSDate(d, true); // UTC
}

function icalDate(d: Date, zone: string): ICAL.Time {
  const l = DateTime.fromJSDate(d, { zone });
  return ICAL.Time.fromData({ year: l.year, month: l.month, day: l.day, isDate: true });
}

export async function buildCalendar(db: DB, userId: string, now = new Date()): Promise<string> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new ApiError(404, "Not found.");
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const since = new Date(now.getTime() - 120 * 86_400_000);
  const rows = await db
    .select({ t: tasks, code: courses.code, courseName: courses.name })
    .from(tasks)
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(
      and(
        eq(tasks.userId, userId),
        isNull(tasks.deletedAt),
        eq(tasks.lifecycle, "active"),
        sql`(${courses.id} IS NULL OR NOT ${courses.hidden})`,
        or(gt(tasks.dueAt, since), gt(tasks.startAt, since)),
      ),
    );

  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.updatePropertyWithValue("prodid", "-//Due Reminder//Calendar export//EN");
  cal.updatePropertyWithValue("version", "2.0");
  cal.updatePropertyWithValue("calscale", "GREGORIAN");
  cal.updatePropertyWithValue("x-wr-calname", "Due Reminder");
  cal.updatePropertyWithValue("x-wr-timezone", u.timezone);
  cal.updatePropertyWithValue("x-published-ttl", "PT1H");

  for (const { t, code, courseName } of rows) {
    const exam = isExamLike({ type: t.type, startAt: t.startAt });
    const scheduled = isScheduled(t);
    const window = windowEnd(t) !== null;
    if (t.dateStatus === "week_only" && !window) continue;
    const at = window ? t.startAt : exam ? t.startAt ?? t.dueAt : t.dueAt;
    if (!at) continue;
    const ev = new ICAL.Component("vevent");
    ev.updatePropertyWithValue("uid", `${t.id}@due-reminder`);
    ev.updatePropertyWithValue("dtstamp", icalTime(t.updatedAt));
    const done = isComplete({ status: t.status, submissionStatus: t.submissionStatus });
    ev.updatePropertyWithValue("summary", `${done ? "✓ " : ""}${code ? `${code}: ` : ""}${t.title}`);
    // Date-only items (including an exam with a date but no time) are all-day events on their own
    // calendar day; a multi-day exam window spans its days.
    if (t.allDay || window) {
      const zone = t.timezone || u.timezone;
      const day = icalDate(at, zone);
      const next = ((scheduled || window) && t.endAt && t.endAt > at ? icalDate(t.endAt, zone) : day).clone();
      next.adjust(1, 0, 0, 0);
      ev.updatePropertyWithValue("dtstart", day);
      ev.updatePropertyWithValue("dtend", next);
    } else {
      ev.updatePropertyWithValue("dtstart", icalTime(at));
      ev.updatePropertyWithValue("dtend", icalTime(scheduled && t.endAt && t.endAt > at ? t.endAt : at));
    }
    const lines = [
      `${scheduled && !exam && t.type === "other" ? "Event" : TYPE_LABEL[t.type] ?? "Task"}${courseName ? ` · ${courseName}` : code ? ` · ${code}` : ""}`,
      t.lateDueAt ? `Late submissions until ${DateTime.fromJSDate(t.lateDueAt, { zone: t.lateAllDay ? t.timezone || u.timezone : u.timezone }).toFormat(t.lateAllDay ? "ccc LLL d" : "ccc LLL d, h:mm a")}` : null,
      window ? (t.dateText ?? "Exact day not announced.") : null,
      t.dateStatus === "time_assumed" ? "The source didn't give a time." : null,
      t.url ? `Source: ${t.url}` : null,
      `Open in Due Reminder: ${appUrl}/tasks?task=${t.id}`,
    ].filter(Boolean);
    ev.updatePropertyWithValue("description", lines.join("\n"));
    ev.updatePropertyWithValue("url", `${appUrl}/tasks?task=${t.id}`);
    ev.updatePropertyWithValue("transp", "TRANSPARENT");
    if (exam) ev.updatePropertyWithValue("categories", "Exam");
    cal.addSubcomponent(ev);
  }
  return cal.toString();
}

export async function userIdForCalendarToken(db: DB, token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [s] = await db.select({ userId: userSettings.userId }).from(userSettings).where(eq(userSettings.calendarToken, token));
  return s?.userId ?? null;
}
