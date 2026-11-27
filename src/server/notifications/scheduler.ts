/**
 * Reminder generation and delivery. Runs server-side from the background tick, so reminders fire
 * with the browser closed.
 *
 *  - Reminders: for each open, active, unsubmitted task, only the *current* offset window fires
 *    (e.g. after downtime we send "due in 2 days", not a stale "due in 7 days" as well).
 *    Dedupe key includes the due timestamp, so a deadline change re-arms reminders.
 *  - Overdue alerts: once per (task, due date), within 7 days after the deadline.
 *  - Daily digest: once per local day at the user's digest hour.
 *  - Delivery: pending email/push deliveries are sent with up to 3 attempts.
 */
import { and, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, notificationDeliveries, notifications, pushSubscriptions, tasks, userSettings, users } from "../db/schema";
import { emailConfigured, pushConfigured, sendEmail, sendPush } from "./channels";
import { queueNotification } from "./queue";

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

interface Row {
  task: typeof tasks.$inferSelect;
  courseCode: string | null;
  muted: boolean | null;
  timezone: string;
  offsets: number[];
  overdueAlerts: boolean;
}

export async function generateReminders(db: DB, now = new Date()): Promise<{ reminders: number; overdue: number }> {
  const horizon = new Date(now.getTime() + 60 * 24 * 3600 * 1000);
  const past = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const rows: Row[] = (
    await db
      .select({ task: tasks, courseCode: courses.code, muted: courses.muted, timezone: users.timezone, offsets: userSettings.reminderOffsets, overdueAlerts: userSettings.overdueAlerts, demoExp: users.demoExpiresAt })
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
    if (r.muted) continue;
    const t = r.task;
    if (DONE_SUBMISSION.includes(t.submissionStatus)) continue;
    const isExam = EXAMS.includes(t.type) || (t.type === "quiz" && !!t.startAt);
    const eventAt = isExam ? t.startAt ?? t.dueAt : t.dueAt;
    if (!eventAt) continue;
    const where = r.courseCode ? ` (${r.courseCode})` : "";
    const when = DateTime.fromJSDate(eventAt, { zone: r.timezone });
    const whenText = t.allDay ? when.toFormat("ccc LLL d") + " (time not specified)" : when.toFormat("ccc LLL d, h:mm a ZZZZ");
    const off = activeOffset(eventAt, now, r.offsets ?? []);
    if (off !== null) {
      const created = await queueNotification(db, t.userId, {
        kind: "reminder",
        taskId: t.id,
        title: `${isExam ? "Starts" : "Due"} in ${humanUntil(eventAt.getTime() - now.getTime())}: ${t.title}${where}`,
        body: `${isExam ? "Starts" : "Due"} ${whenText}${t.lateDueAt ? ` · late deadline ${DateTime.fromJSDate(t.lateDueAt, { zone: r.timezone }).toFormat("ccc LLL d, h:mm a")}` : ""}. (${humanOffset(off)} reminder)`,
        url: `/tasks?task=${t.id}`,
        dedupeKey: `reminder:${t.id}:${off}:${eventAt.toISOString()}`,
      });
      if (created) reminders++;
    }
    if (!isExam && t.dueAt && t.dueAt <= now && t.dueAt > past && r.overdueAlerts) {
      const lateOpen = t.lateDueAt && t.lateDueAt > now;
      const created = await queueNotification(db, t.userId, {
        kind: "overdue",
        taskId: t.id,
        title: `Overdue: ${t.title}${where}`,
        body: lateOpen
          ? `Was due ${whenText}. Late submissions accepted until ${DateTime.fromJSDate(t.lateDueAt!, { zone: r.timezone }).toFormat("ccc LLL d, h:mm a")}.`
          : `Was due ${whenText}. Mark it done if you've submitted it.`,
        url: `/tasks?task=${t.id}`,
        dedupeKey: `overdue:${t.id}:${t.dueAt.toISOString()}`,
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
    const upcoming = await db
      .select({ title: tasks.title, dueAt: tasks.dueAt, code: courses.code, allDay: tasks.allDay })
      .from(tasks)
      .leftJoin(courses, eq(courses.id, tasks.courseId))
      .where(
        and(eq(tasks.userId, u.userId), isNull(tasks.deletedAt), eq(tasks.status, "open"), eq(tasks.lifecycle, "active"), sql`${tasks.submissionStatus} NOT IN ('submitted','graded','excused')`, gt(tasks.dueAt, now), lte(tasks.dueAt, dayEnd)),
      )
      .orderBy(tasks.dueAt)
      .limit(15);
    const [{ n: overdueCount }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tasks)
      .where(
        and(eq(tasks.userId, u.userId), isNull(tasks.deletedAt), eq(tasks.status, "open"), eq(tasks.lifecycle, "active"), sql`${tasks.submissionStatus} NOT IN ('submitted','graded','excused')`, lt(tasks.dueAt, now), gt(tasks.dueAt, new Date(now.getTime() - 14 * 86400000))),
      );
    if (upcoming.length === 0 && Number(overdueCount) === 0) continue;
    const lines = upcoming.map((x) => `• ${DateTime.fromJSDate(x.dueAt!, { zone: u.tz }).toFormat(x.allDay ? "ccc LLL d" : "ccc LLL d h:mm a")} — ${x.title}${x.code ? ` (${x.code})` : ""}`);
    const created = await queueNotification(db, u.userId, {
      kind: "digest",
      title: `Daily digest: ${[upcoming.length ? `${upcoming.length} due in the next 3 days` : "", Number(overdueCount) ? `${overdueCount} overdue` : ""].filter(Boolean).join(", ")}`,
      body: lines.join("\n") || "Nothing due in the next 3 days.",
      url: "/dashboard",
      dedupeKey: `digest:${local.toISODate()}`,
    });
    if (created) sent++;
  }
  return sent;
}

export async function deliverPending(db: DB, now = new Date(), limit = 100): Promise<{ sent: number; failed: number; skipped: number }> {
  const pending = await db
    .select({ d: notificationDeliveries, n: notifications, email: users.email, notifyEmail: userSettings.notificationEmail })
    .from(notificationDeliveries)
    .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
    .innerJoin(users, eq(users.id, notificationDeliveries.userId))
    .leftJoin(userSettings, eq(userSettings.userId, notificationDeliveries.userId))
    .where(and(inArray(notificationDeliveries.status, ["pending", "failed"]), lt(notificationDeliveries.attempts, 3), inArray(notificationDeliveries.channel, ["email", "push"])))
    .limit(limit);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const { d, n, email, notifyEmail } of pending) {
    // Simple backoff for failed attempts: 2^attempts minutes.
    if (d.status === "failed" && d.createdAt.getTime() + 2 ** d.attempts * 60000 > now.getTime()) continue;
    const mark = (status: string, err?: string | null) =>
      db
        .update(notificationDeliveries)
        .set({ status, attempts: d.attempts + 1, lastError: err ?? null, sentAt: status === "sent" ? now : null })
        .where(eq(notificationDeliveries.id, d.id));
    try {
      if (d.channel === "email") {
        if (!emailConfigured()) {
          await mark("skipped", "Email is not configured on this server.");
          skipped++;
          continue;
        }
        await sendEmail(notifyEmail || email, n.title, n.body, n.url);
        await mark("sent");
        sent++;
      } else if (d.channel === "push") {
        if (!pushConfigured()) {
          await mark("skipped", "Web Push is not configured on this server.");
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
          const r = await sendPush(s, { title: n.title, body: n.body, url: n.url, tag: n.dedupeKey });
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
