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
import { and, eq, gt, gte, isNull, lte, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, notificationDeliveries, notifications, pushSubscriptions, tasks, userSettings, users } from "../db/schema";
import { emailConfigured, pushConfigured, sendEmail, sendPush } from "./channels";
import { queueNotification } from "./queue";
import { reminderRecipients } from "./recipients";
import { isExamLike, isOverdue, isScheduled, OVERDUE_WINDOW_DAYS } from "@/lib/task-rules";

const OVERDUE_ALERT_WINDOW_MS = 7 * 86_400_000;
const DONE_SUBMISSION = ["submitted", "graded", "excused"];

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

/** What reminders count to: an exam's start, anything else's due time; nothing for a week given instead of a day. */
const eventAtOf = (t: { type: string; startAt: Date | null; dueAt: Date | null; dateStatus: string }) => (t.dateStatus === "week_only" ? null : isExamLike(t) ? t.startAt ?? t.dueAt : t.dueAt);

type OverdueTask = Pick<typeof tasks.$inferSelect, "type" | "startAt" | "dueAt" | "dateStatus" | "createdAt" | "lateDueAt">;

/** Work imported after its deadline merits an alert only while it can still be handed in. */
function eligibleForOverdueAlert(t: OverdueTask, now: Date): t is OverdueTask & { dueAt: Date } {
  return t.dueAt !== null && t.dateStatus !== "week_only" && !isScheduled(t)
    && t.dueAt <= now && now.getTime() - t.dueAt.getTime() < OVERDUE_ALERT_WINDOW_MS
    && (t.createdAt < t.dueAt || (t.lateDueAt !== null && t.lateDueAt > now));
}

type ReminderTask = Pick<typeof tasks.$inferSelect, "type" | "title" | "startAt" | "dueAt" | "dateStatus" | "allDay" | "timezone" | "lateDueAt" | "lateAllDay">;

function deadlineMessage(t: ReminderTask, eventAt: Date, timezone: string, courseCode: string | null, now: Date, offset: number | null) {
  const starts = isScheduled(t);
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
      title: `${starts ? "Starts" : "Due"} ${t.allDay ? when.toFormat("ccc LLL d") : `in ${humanUntil(eventAt.getTime() - now.getTime())}`}: ${t.title}${where}`,
      body: `${starts ? "Starts" : "Due"} ${whenText}${lateText ? ` · late deadline ${lateText}` : ""}.${t.allDay ? "" : ` (${humanOffset(offset)} reminder)`}`,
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

export async function generateReminders(db: DB, at?: Date): Promise<{ reminders: number; overdue: number }> {
  const scanTime = at ?? new Date();
  const horizon = new Date(scanTime.getTime() + 60 * 24 * 3600 * 1000);
  const past = new Date(scanTime.getTime() - OVERDUE_ALERT_WINDOW_MS);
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
          or(and(gt(tasks.dueAt, past), lte(tasks.dueAt, horizon)), and(gt(tasks.startAt, scanTime), lte(tasks.startAt, horizon))),
        ),
      )
  ).filter((r) => !r.demoExp || r.demoExp > scanTime);

  let reminders = 0;
  let overdue = 0;
  for (const r of rows) {
    if (r.muted || r.archived) continue;
    const t = r.task;
    if (DONE_SUBMISSION.includes(t.submissionStatus)) continue;
    const eventAt = eventAtOf(t);
    if (!eventAt) continue;
    const now = at ?? new Date();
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
    if (r.overdueAlerts && eligibleForOverdueAlert(t, now)) {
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

const digestKey = (local: DateTime) => `digest:${local.toISODate()}`;

/** A digest can wait in the delivery queue. Use the same current task list at both stages. */
async function digestMessage(db: DB, userId: string, local: DateTime) {
  const now = local.toJSDate();
  const dayEnd = local.plus({ days: 3 }).endOf("day").toJSDate();
  const recent = new Date(now.getTime() - OVERDUE_WINDOW_DAYS * 86_400_000);
  const rows = await db
    .select({
      title: tasks.title, type: tasks.type, dueAt: tasks.dueAt, startAt: tasks.startAt, lateDueAt: tasks.lateDueAt,
      status: tasks.status, submissionStatus: tasks.submissionStatus, lifecycle: tasks.lifecycle,
      dateStatus: tasks.dateStatus, code: courses.code, allDay: tasks.allDay, zone: tasks.timezone,
    })
    .from(tasks)
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(
      eq(tasks.userId, userId),
      isNull(tasks.deletedAt),
      eq(tasks.status, "open"),
      eq(tasks.lifecycle, "active"),
      sql`${tasks.submissionStatus} NOT IN ('submitted','graded','excused')`,
      sql`(${courses.id} IS NULL OR (NOT ${courses.hidden} AND NOT ${courses.muted}))`,
      or(
        and(gte(tasks.dueAt, recent), lte(tasks.dueAt, dayEnd)),
        and(gt(tasks.startAt, now), lte(tasks.startAt, dayEnd)),
        and(lte(tasks.dueAt, now), gt(tasks.lateDueAt, now)),
      ),
    ));
  const overdueCount = rows.filter((x) => isOverdue(x, now.getTime())).length;
  const upcoming = rows
    .flatMap((x) => {
      const at = eventAtOf(x);
      return at && at > now && at <= dayEnd ? [{ ...x, at }] : [];
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  if (!upcoming.length && !overdueCount) return null;
  const lines = upcoming.slice(0, 15).map((x) => {
    const when = DateTime.fromJSDate(x.at, { zone: x.allDay && x.zone ? x.zone : local.zone });
    return `• ${when.toFormat(x.allDay ? "ccc LLL d" : "ccc LLL d h:mm a")} — ${x.title}${x.code ? ` (${x.code})` : ""}`;
  });
  return {
    title: `Daily digest: ${[upcoming.length ? `${upcoming.length} due in the next 3 days` : "", overdueCount ? `${overdueCount} overdue` : ""].filter(Boolean).join(", ")}`,
    body: lines.join("\n").slice(0, 2000) || "Nothing due in the next 3 days.",
  };
}

export async function generateDigests(db: DB, at?: Date): Promise<number> {
  const list = await db
    .select({ userId: users.id, tz: users.timezone, hour: userSettings.digestHour, demoExp: users.demoExpiresAt })
    .from(users)
    .innerJoin(userSettings, eq(userSettings.userId, users.id))
    .where(eq(userSettings.digestEnabled, true));
  let sent = 0;
  for (const u of list) {
    const now = at ?? new Date();
    if (u.demoExp && u.demoExp < now) continue;
    const local = DateTime.fromJSDate(now, { zone: u.tz });
    if (local.hour < u.hour) continue;
    const message = await digestMessage(db, u.userId, local);
    if (!message) continue;
    const created = await queueNotification(db, u.userId, {
      kind: "digest",
      ...message,
      url: "/today",
      dedupeKey: digestKey(local),
    });
    if (created) sent++;
  }
  return sent;
}

interface PendingDelivery {
  d: typeof notificationDeliveries.$inferSelect;
  n: typeof notifications.$inferSelect;
  prefs: typeof userSettings.$inferSelect | null;
  task: (OverdueTask & Pick<typeof tasks.$inferSelect, "status" | "submissionStatus" | "lifecycle" | "deletedAt" | "reminderOffsets">) | null;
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
  if (!current || current.getTime() !== keyed.at) return "The deadline changed before this was sent; reminders follow the new date.";
  if (n.kind === "reminder") {
    if (current <= now) return "The deadline had already passed when this could be sent.";
    const offsets = task.reminderOffsets ?? course?.reminderOffsets ?? prefs?.reminderOffsets ?? [];
    if (activeOffset(current, now, offsets) !== keyed.offset) return "This reminder time no longer applies.";
  } else if (!eligibleForOverdueAlert(task, now)) {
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

function deliveryClaim(id: string, claimedAt: Date) {
  return and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.status, "sending"), eq(notificationDeliveries.lastAttemptAt, claimedAt));
}

// A slow delivery can outlive a settings or task change. Read each claimed row just
// before use and skip rows already removed or reclaimed by another worker.
async function currentDelivery(db: DB, id: string, claimedAt: Date) {
  const [row] = await db
    .select({
      d: notificationDeliveries,
      n: notifications,
      prefs: userSettings,
      timezone: users.timezone,
      task: { title: tasks.title, createdAt: tasks.createdAt, allDay: tasks.allDay, lateAllDay: tasks.lateAllDay, lateDueAt: tasks.lateDueAt, timezone: tasks.timezone, type: tasks.type, status: tasks.status, submissionStatus: tasks.submissionStatus, lifecycle: tasks.lifecycle, deletedAt: tasks.deletedAt, dueAt: tasks.dueAt, startAt: tasks.startAt, dateStatus: tasks.dateStatus, reminderOffsets: tasks.reminderOffsets },
      course: { code: courses.code, muted: courses.muted, hidden: courses.hidden, reminderOffsets: courses.reminderOffsets },
    })
    .from(notificationDeliveries)
    .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
    .innerJoin(users, eq(users.id, notificationDeliveries.userId))
    .leftJoin(userSettings, eq(userSettings.userId, notificationDeliveries.userId))
    .leftJoin(tasks, eq(tasks.id, notifications.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(deliveryClaim(id, claimedAt));
  return row;
}

export async function deliverPending(db: DB, at?: Date, limit = 100): Promise<{ sent: number; failed: number; skipped: number }> {
  const claimedAt = at ?? new Date();
  const ids = await claimDeliveries(db, claimedAt, limit);
  if (!ids.length) return { sent: 0, failed: 0, skipped: 0 };
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const id of ids) {
    const row = await currentDelivery(db, id, claimedAt);
    if (!row) continue;
    const { d, n } = row;
    // The claim time stays fixed. Delivery windows and retry delays follow the live clock.
    const now = at ?? new Date();
    const mark = (status: string, err?: string | null) => {
      const finished = at ?? new Date();
      return db
        .update(notificationDeliveries)
        .set({ status, attempts: d.attempts + 1, lastError: err ?? null, sentAt: status === "sent" ? finished : null, lastAttemptAt: finished })
        .where(deliveryClaim(id, claimedAt));
    };
    // A delivery can wait (retries, a backlog after downtime). Send it only if it is still true and
    // still wanted: not after the deadline moved, the student turned the channel off, and so on.
    const staleAt = (time: Date) => n.kind === "digest" && digestKey(DateTime.fromJSDate(time, { zone: row.timezone })) !== n.dedupeKey
      ? "This daily digest no longer applies." : staleReason(row, time);
    const stale = staleAt(now);
    if (stale) {
      await db.update(notificationDeliveries).set({ status: "skipped", lastError: stale }).where(deliveryClaim(id, claimedAt));
      skipped++;
      continue;
    }
    const deadline = keyedDeadline(n.kind, n.dedupeKey);
    let message = deadline && row.task
      ? deadlineMessage(row.task, new Date(deadline.at), row.timezone, row.course?.code ?? null, now, deadline.offset)
      : n;
    try {
      if (n.kind === "digest") {
        const local = DateTime.fromJSDate(now, { zone: row.timezone });
        const digest = await digestMessage(db, d.userId, local);
        if (!digest) {
          await mark("skipped", "This daily digest no longer applies.");
          skipped++;
          continue;
        }
        message = digest;
      }
      if (d.channel === "email") {
        if (!emailConfigured()) {
          await mark("skipped", "Email isn't available.");
          skipped++;
          continue;
        }
        // The address may predate verification, or a linked identity may have been removed.
        const { recipient, enabled } = await reminderRecipients(db, d.userId);
        if (!enabled && n.kind !== "test") {
          await mark("skipped", "Email notifications were turned off before this was sent.");
          skipped++;
          continue;
        }
        if (!recipient) {
          await mark("skipped", "Choose a verified email in Settings.");
          skipped++;
          continue;
        }
        const expired = staleAt(at ?? new Date());
        if (expired) {
          await mark("skipped", expired);
          skipped++;
          continue;
        }
        await sendEmail(recipient, message.title, message.body, n.url);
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
        let expired: string | null = null;
        for (const s of subs) {
          expired = staleAt(at ?? new Date());
          if (expired) break;
          const r = await sendPush(s, { title: message.title, body: message.body, url: n.url, tag: n.dedupeKey });
          if (r === "gone") await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
          else ok++;
        }
        if (ok > 0) {
          await mark("sent");
          sent++;
        } else {
          await mark("skipped", expired ?? "All push subscriptions had expired.");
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
