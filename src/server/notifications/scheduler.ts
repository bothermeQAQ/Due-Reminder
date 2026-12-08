/**
 * Reminder generation and delivery. Runs server-side from the background tick, so reminders fire
 * with the browser closed.
 *
 *  - Reminders: for each open, active, unsubmitted task, only the *current* offset window fires
 *    (e.g. after downtime we send "due in 2 days", not a stale "due in 7 days" as well).
 *    Dedupe key includes the due timestamp, so a deadline change re-arms reminders.
 *  - Overdue alerts: once per (task, due date), within 7 days after the deadline.
 *  - Daily digest: once per local day at the user's digest hour.
 *  - Offsets: task override › course override › the user's defaults. Muted or archived courses get none.
 *  - Delivery: pending email/push deliveries are sent with up to 3 attempts (backoff from the last
 *    attempt). Each is re-checked at send time (`staleReason`): nothing goes out for a task completed
 *    or rescheduled meanwhile, after its deadline, or on a channel/alert the student turned off.
 */
import { and, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, notificationDeliveries, notifications, pushSubscriptions, tasks, userSettings, users } from "../db/schema";
import { emailConfigured, pushConfigured, sendEmail, sendPush } from "./channels";
import { queueNotification } from "./queue";
import { OVERDUE_WINDOW_DAYS } from "@/lib/task-rules";

const OVERDUE_ALERT_WINDOW_MS = 7 * 86_400_000;
const DONE_SUBMISSION = ["submitted", "graded", "excused"];
const EXAMS = ["exam", "midterm", "final"];

export function humanOffset(min: number): string {
  if (min % 10080 === 0) return `${min / 10080} week${min === 10080 ? "" : "s"}`;
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? "" : "s"}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? "" : "s"}`;
  return `${min} minutes`;
}

function humanUntil(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hour${h === 1 ? "" : "s"}`;
  return `${Math.round(h / 24)} days`;
}

/** Which reminder offset (minutes) is active right now for a deadline, or null. */
export function activeOffset(eventAt: Date, now: Date, offsets: number[]): number | null {
  const until = (eventAt.getTime() - now.getTime()) / 60000;
  if (until <= 0) return null;
  const sorted = [...new Set(offsets)].filter((o) => o > 0).sort((a, b) => a - b);
  // Smallest offset whose fire time has passed: until <= offset.
  for (const o of sorted) if (until <= o) return o;
  return null;
}

/** Reminder and overdue alerts name the deadline they were made for; delivery re-checks it. */
const reminderKey = (taskId: string, offset: number, eventAt: Date) => `reminder:${taskId}:${offset}:${eventAt.toISOString()}`;
const overdueKey = (taskId: string, dueAt: Date) => `overdue:${taskId}:${dueAt.toISOString()}`;

function keyedDeadline(kind: string, key: string): { at: number; offset: number | null } | null {
  const parts = key.split(":");
  if (kind === "reminder" && parts[0] === "reminder" && parts.length >= 4) {
    const at = Date.parse(parts.slice(3).join(":"));
    return Number.isNaN(at) ? null : { at, offset: Number(parts[2]) };
  }
  if (kind === "overdue" && parts[0] === "overdue" && parts.length >= 3) {
    const at = Date.parse(parts.slice(2).join(":"));
    return Number.isNaN(at) ? null : { at, offset: null };
  }
  return null;
}

const isExamRow = (t: { type: string; startAt: Date | null }) => EXAMS.includes(t.type) || (t.type === "quiz" && !!t.startAt);
/** What reminders count to: an exam's start, anything else's due time; nothing for a week given instead of a day. */
const eventAtOf = (t: { type: string; startAt: Date | null; dueAt: Date | null; dateStatus: string }) => (t.dateStatus === "week_only" ? null : isExamRow(t) ? t.startAt ?? t.dueAt : t.dueAt);

type ReminderTask = Pick<typeof tasks.$inferSelect, "type" | "title" | "startAt" | "allDay" | "timezone" | "lateDueAt" | "lateAllDay">;

function deadlineMessage(t: ReminderTask, eventAt: Date, timezone: string, courseCode: string | null, now: Date, offset: number | null) {
  const isExam = isExamRow(t);
  const where = courseCode ? ` (${courseCode})` : "";
  // A date-only deadline is named by its own calendar day (its import zone), not shifted by travel.
  const when = t.allDay && t.timezone ? DateTime.fromJSDate(eventAt, { zone: t.timezone }) : DateTime.fromJSDate(eventAt, { zone: timezone });
  const whenText = t.allDay ? when.toFormat("ccc LLL d") + " (time not specified)" : when.toFormat("ccc LLL d, h:mm a ZZZZ");
  // A date-only late deadline, like a date-only due date, is named by its own day and no time.
  const lateText = t.lateDueAt
    ? DateTime.fromJSDate(t.lateDueAt, { zone: t.lateAllDay && t.timezone ? t.timezone : timezone }).toFormat(t.lateAllDay ? "ccc LLL d" : "ccc LLL d, h:mm a")
    : null;
  if (offset !== null) {
    return {
      title: `${isExam ? "Starts" : "Due"} in ${humanUntil(eventAt.getTime() - now.getTime())}: ${t.title}${where}`,
      body: `${isExam ? "Starts" : "Due"} ${whenText}${lateText ? ` · late deadline ${lateText}` : ""}. (${humanOffset(offset)} reminder)`,
    };
  }
  return {
    title: `Overdue: ${t.title}${where}`,
    body: t.lateDueAt && t.lateDueAt > now
      ? `Was due ${whenText}. Late submissions accepted until ${lateText}.`
      : `Was due ${whenText}. Mark it done if you've submitted it.`,
  };
}

interface Row {
  task: typeof tasks.$inferSelect;
  courseCode: string | null;
  muted: boolean | null;
  archived: boolean | null;
  courseOffsets: number[] | null;
  timezone: string;
  offsets: number[];
  overdueAlerts: boolean;
}

export async function generateReminders(db: DB, now = new Date()): Promise<{ reminders: number; overdue: number }> {
  const horizon = new Date(now.getTime() + 60 * 24 * 3600 * 1000);
  const past = new Date(now.getTime() - OVERDUE_ALERT_WINDOW_MS);
  const rows: Row[] = (
    await db
      .select({
        task: tasks,
        courseCode: courses.code,
        muted: courses.muted,
        archived: courses.hidden,
        courseOffsets: courses.reminderOffsets,
        timezone: users.timezone,
        offsets: userSettings.reminderOffsets,
        overdueAlerts: userSettings.overdueAlerts,
        demoExp: users.demoExpiresAt,
      })
      .from(tasks)
      .innerJoin(users, eq(users.id, tasks.userId))
      .innerJoin(userSettings, eq(userSettings.userId, tasks.userId))
      .leftJoin(courses, eq(courses.id, tasks.courseId))
      .where(
        and(
          isNull(tasks.deletedAt),
          eq(tasks.status, "open"),
          eq(tasks.lifecycle, "active"),
          sql`${tasks.submissionStatus} NOT IN ('submitted','graded','excused')`,
          or(and(gt(tasks.dueAt, past), lte(tasks.dueAt, horizon)), and(gt(tasks.startAt, now), lte(tasks.startAt, horizon))),
        ),
      )
  ).filter((r) => !r.demoExp || r.demoExp > now);

  let reminders = 0;
  let overdue = 0;
  for (const r of rows) {
    if (r.muted || r.archived) continue;
    const t = r.task;
    if (DONE_SUBMISSION.includes(t.submissionStatus)) continue;
    const isExam = isExamRow(t);
    const eventAt = eventAtOf(t);
    if (!eventAt) continue;
    const off = activeOffset(eventAt, now, t.reminderOffsets ?? r.courseOffsets ?? r.offsets ?? []);
    if (off !== null) {
      const created = await queueNotification(db, t.userId, {
        kind: "reminder",
        taskId: t.id,
        ...deadlineMessage(t, eventAt, r.timezone, r.courseCode, now, off),
        url: `/tasks?task=${t.id}`,
        dedupeKey: reminderKey(t.id, off, eventAt),
      });
      if (created) reminders++;
    }
    // Something first added after its deadline (a course imported mid-term) is no news: no alert,
    // unless it can still be handed in late.
    const knownBeforeDue = t.createdAt < t.dueAt! || (t.lateDueAt != null && t.lateDueAt > now);
    if (!isExam && t.dueAt && t.dueAt <= now && t.dueAt > past && r.overdueAlerts && knownBeforeDue) {
      const created = await queueNotification(db, t.userId, {
        kind: "overdue",
        taskId: t.id,
        ...deadlineMessage(t, eventAt, r.timezone, r.courseCode, now, null),
        url: `/tasks?task=${t.id}`,
        dedupeKey: overdueKey(t.id, t.dueAt),
      });
      if (created) overdue++;
    }
  }
  return { reminders, overdue };
}

export async function generateDigests(db: DB, now = new Date()): Promise<number> {
  const list = await db
    .select({ userId: users.id, tz: users.timezone, hour: userSettings.digestHour, demoExp: users.demoExpiresAt })
    .from(users)
    .innerJoin(userSettings, eq(userSettings.userId, users.id))
    .where(eq(userSettings.digestEnabled, true));
  let sent = 0;
  for (const u of list) {
    if (u.demoExp && u.demoExp < now) continue;
    const local = DateTime.fromJSDate(now, { zone: u.tz });
    if (local.hour < u.hour) continue;
    const dayEnd = local.plus({ days: 3 }).endOf("day").toJSDate();
    const open = and(
      eq(tasks.userId, u.userId),
      isNull(tasks.deletedAt),
      eq(tasks.status, "open"),
      eq(tasks.lifecycle, "active"),
      sql`${tasks.submissionStatus} NOT IN ('submitted','graded','excused')`,
      // Archived and muted courses stay out of the digest.
      sql`(${courses.id} IS NULL OR (NOT ${courses.hidden} AND NOT ${courses.muted}))`,
    );
    // Exams count by their start time (many have no due time at all), everything else by its due time.
    const upcoming = (
      await db
        .select({ title: tasks.title, type: tasks.type, dueAt: tasks.dueAt, startAt: tasks.startAt, dateStatus: tasks.dateStatus, code: courses.code, allDay: tasks.allDay, zone: tasks.timezone })
        .from(tasks)
        .leftJoin(courses, eq(courses.id, tasks.courseId))
        .where(and(open, or(and(gt(tasks.dueAt, now), lte(tasks.dueAt, dayEnd)), and(gt(tasks.startAt, now), lte(tasks.startAt, dayEnd)))))
    )
      .map((x) => ({ ...x, at: eventAtOf(x)! }))
      .filter((x) => x.at && x.at > now && x.at <= dayEnd)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, 15);
    const [{ n: overdueCount }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tasks)
      .leftJoin(courses, eq(courses.id, tasks.courseId))
      .where(and(open, sql`${tasks.type} NOT IN ('exam','midterm','final')`, lt(tasks.dueAt, now), gt(tasks.dueAt, new Date(now.getTime() - OVERDUE_WINDOW_DAYS * 86400000))));
    if (upcoming.length === 0 && Number(overdueCount) === 0) continue;
    const lines = upcoming.map((x) => `• ${DateTime.fromJSDate(x.at, { zone: x.allDay && x.zone ? x.zone : u.tz }).toFormat(x.allDay ? "ccc LLL d" : "ccc LLL d h:mm a")} — ${x.title}${x.code ? ` (${x.code})` : ""}`);
    const created = await queueNotification(db, u.userId, {
      kind: "digest",
      title: `Daily digest: ${[upcoming.length ? `${upcoming.length} due in the next 3 days` : "", Number(overdueCount) ? `${overdueCount} overdue` : ""].filter(Boolean).join(", ")}`,
      body: lines.join("\n") || "Nothing due in the next 3 days.",
      url: "/today",
      dedupeKey: `digest:${local.toISODate()}`,
    });
    if (created) sent++;
  }
  return sent;
}

interface PendingDelivery {
  d: typeof notificationDeliveries.$inferSelect;
  n: typeof notifications.$inferSelect;
  prefs: typeof userSettings.$inferSelect | null;
  task: { type: string; status: string; submissionStatus: string; lifecycle: string; deletedAt: Date | null; dueAt: Date | null; startAt: Date | null; dateStatus: string; reminderOffsets: number[] | null } | null;
  course: { muted: boolean; hidden: boolean; reminderOffsets: number[] | null } | null;
}

/** Why a queued email/push should no longer go out, or null if it should. */
export function staleReason({ d, n, prefs, task, course }: PendingDelivery, now: Date): string | null {
  if (n.kind !== "test") {
    const channels = prefs?.channels ?? { inApp: true, email: false, push: false };
    if (d.channel === "email" && !channels.email) return "Email notifications were turned off before this was sent.";
    if (d.channel === "push" && !channels.push) return "Push notifications were turned off before this was sent.";
    if (prefs) {
      if ((n.kind === "change" || n.kind === "conflict") && !prefs.changeAlerts) return "Change alerts were turned off before this was sent.";
      if (n.kind === "new_task" && !prefs.newTaskAlerts) return "New-task alerts were turned off before this was sent.";
      if (n.kind === "overdue" && !prefs.overdueAlerts) return "Overdue alerts were turned off before this was sent.";
      if (n.kind === "digest" && !prefs.digestEnabled) return "The daily digest was turned off before this was sent.";
    }
    if (course && (course.muted || course.hidden)) return "The course was muted or archived before this was sent.";
  }
  if (n.kind !== "reminder" && n.kind !== "overdue") return null;
  if (!task) return "The task was removed before delivery.";
  if (task.status === "done" || DONE_SUBMISSION.includes(task.submissionStatus) || task.lifecycle !== "active" || task.deletedAt) return "The task was completed or removed before delivery.";
  const keyed = keyedDeadline(n.kind, n.dedupeKey);
  if (!keyed) return null;
  const current = n.kind === "reminder" ? eventAtOf(task) : task.dueAt;
  if (!current || Math.abs(current.getTime() - keyed.at) >= 60_000) return "The deadline changed before this was sent; reminders follow the new date.";
  if (n.kind === "reminder") {
    if (current <= now) return "The deadline had already passed when this could be sent.";
    const offsets = task.reminderOffsets ?? course?.reminderOffsets ?? prefs?.reminderOffsets ?? [];
    if (activeOffset(current, now, offsets) !== keyed.offset) return "This reminder time no longer applies.";
  } else if (isExamRow(task) || current > now || now.getTime() - current.getTime() >= OVERDUE_ALERT_WINDOW_MS) {
    return "This overdue alert no longer applies.";
  }
  return null;
}

/**
 * Claim deliveries atomically so two workers (or a tick that outlived its lease) can never send the
 * same email/push twice: rows move to "sending" inside one UPDATE … FOR UPDATE SKIP LOCKED. A row left
 * in "sending" by a crashed worker is retried after 10 minutes (at-least-once after a crash).
 */
async function claimDeliveries(db: DB, now: Date, limit: number): Promise<string[]> {
  const res = await db.execute(sql`
    UPDATE ${notificationDeliveries} SET status = 'sending', last_attempt_at = ${now}
    WHERE id IN (
      SELECT id FROM ${notificationDeliveries}
      WHERE channel IN ('email', 'push') AND attempts < 3 AND (
        status = 'pending'
        OR (status = 'failed' AND coalesce(last_attempt_at, created_at) + make_interval(mins => power(2, attempts)::int) <= ${now})
        OR (status = 'sending' AND last_attempt_at < ${new Date(now.getTime() - 10 * 60_000)})
      )
      ORDER BY created_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`);
  const rows = (res as unknown as { rows?: Array<{ id: string }> }).rows ?? (res as unknown as Array<{ id: string }>);
  return rows.map((r) => r.id);
}

export async function deliverPending(db: DB, now = new Date(), limit = 100): Promise<{ sent: number; failed: number; skipped: number }> {
  const ids = await claimDeliveries(db, now, limit);
  if (!ids.length) return { sent: 0, failed: 0, skipped: 0 };
  const pending = await db
    .select({
      d: notificationDeliveries,
      n: notifications,
      email: users.email,
      prefs: userSettings,
      timezone: users.timezone,
      task: { title: tasks.title, allDay: tasks.allDay, lateAllDay: tasks.lateAllDay, lateDueAt: tasks.lateDueAt, timezone: tasks.timezone, type: tasks.type, status: tasks.status, submissionStatus: tasks.submissionStatus, lifecycle: tasks.lifecycle, deletedAt: tasks.deletedAt, dueAt: tasks.dueAt, startAt: tasks.startAt, dateStatus: tasks.dateStatus, reminderOffsets: tasks.reminderOffsets },
      course: { code: courses.code, muted: courses.muted, hidden: courses.hidden, reminderOffsets: courses.reminderOffsets },
    })
    .from(notificationDeliveries)
    .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
    .innerJoin(users, eq(users.id, notificationDeliveries.userId))
    .leftJoin(userSettings, eq(userSettings.userId, notificationDeliveries.userId))
    .leftJoin(tasks, eq(tasks.id, notifications.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(inArray(notificationDeliveries.id, ids));
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of pending) {
    const { d, n, email, prefs } = row;
    const mark = (status: string, err?: string | null) =>
      db
        .update(notificationDeliveries)
        .set({ status, attempts: d.attempts + 1, lastError: err ?? null, sentAt: status === "sent" ? now : null, lastAttemptAt: now })
        .where(eq(notificationDeliveries.id, d.id));
    // A delivery can wait (retries, a backlog after downtime). Send it only if it is still true and
    // still wanted: not after the deadline moved, the student turned the channel off, and so on.
    const stale = staleReason(row, now);
    if (stale) {
      await db.update(notificationDeliveries).set({ status: "skipped", lastError: stale }).where(eq(notificationDeliveries.id, d.id));
      skipped++;
      continue;
    }
    const deadline = keyedDeadline(n.kind, n.dedupeKey);
    const message = deadline && row.task
      ? deadlineMessage(row.task, new Date(deadline.at), row.timezone, row.course?.code ?? null, now, deadline.offset)
      : n;
    try {
      if (d.channel === "email") {
        if (!emailConfigured()) {
          await mark("skipped", "Email isn't available.");
          skipped++;
          continue;
        }
        await sendEmail(prefs?.notificationEmail || email, message.title, message.body, n.url);
        await mark("sent");
        sent++;
      } else if (d.channel === "push") {
        if (!pushConfigured()) {
          await mark("skipped", "Browser notifications aren't available.");
          skipped++;
          continue;
        }
        const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, d.userId));
        if (subs.length === 0) {
          await mark("skipped", "No browser is subscribed to push notifications.");
          skipped++;
          continue;
        }
        let ok = 0;
        for (const s of subs) {
          const r = await sendPush(s, { title: message.title, body: message.body, url: n.url, tag: n.dedupeKey });
          if (r === "gone") await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
          else ok++;
        }
        if (ok > 0) {
          await mark("sent");
          sent++;
        } else {
          await mark("skipped", "All push subscriptions had expired.");
          skipped++;
        }
      }
    } catch (e) {
      await mark("failed", (e as Error).message.slice(0, 300));
      failed++;
    }
  }
  return { sent, failed, skipped };
}
