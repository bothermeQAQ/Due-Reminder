/**
 * Creating notifications. Idempotent by construction: (user_id, dedupe_key) is unique, so the
 * same reminder/alert can be "created" any number of times by retries or concurrent workers and
 * only one row (and one delivery per channel) will ever exist.
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { courses, notificationDeliveries, notifications, tasks, userSettings, users, type UserSettings } from "../db/schema";

export type NotificationKind = "reminder" | "digest" | "overdue" | "change" | "new_task" | "conflict" | "sync_error" | "test" | "chat";

export interface NewNotification {
  kind: NotificationKind;
  title: string;
  body: string;
  taskId?: string | null;
  url?: string | null;
  dedupeKey: string;
  /** Restrict to these channels (e.g. a test notification for one channel). */
  channels?: Array<"in_app" | "email" | "push">;
}

/**
 * The user's switches decide whether an alert exists at all (audit B1/B4: they used to be saved but
 * never read). Course mute/archive silences everything about that course. Test and sync-error
 * messages are always delivered.
 */
async function isSuppressed(db: DB, settings: UserSettings | undefined, n: NewNotification): Promise<boolean> {
  if (n.kind === "test" || n.kind === "sync_error") return false;
  if (settings) {
    if ((n.kind === "change" || n.kind === "conflict") && !settings.changeAlerts) return true;
    if (n.kind === "new_task" && !settings.newTaskAlerts) return true;
    if (n.kind === "overdue" && !settings.overdueAlerts) return true;
  }
  if (n.taskId) {
    const [c] = await db
      .select({ muted: courses.muted, archived: courses.hidden })
      .from(tasks)
      .innerJoin(courses, eq(courses.id, tasks.courseId))
      .where(eq(tasks.id, n.taskId));
    if (c && (c.muted || c.archived)) return true;
  }
  return false;
}

export async function queueNotification(db: DB, userId: string, n: NewNotification): Promise<{ id: string } | null> {
  const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
  if (await isSuppressed(db, settings, n)) return null;
  // If a channel insert fails, the dedupe key must also roll back so a retry can enqueue it.
  return db.transaction((tx) => insertNotification(tx, userId, n, settings));
}

async function insertNotification(db: DB, userId: string, n: NewNotification, settings: UserSettings | undefined) {
  const [row] = await db
    .insert(notifications)
    .values({
      userId,
      taskId: n.taskId ?? null,
      kind: n.kind,
      title: n.title.slice(0, 200),
      body: n.body.slice(0, 2000),
      url: n.url ?? null,
      dedupeKey: n.dedupeKey,
    })
    .onConflictDoNothing({ target: [notifications.userId, notifications.dedupeKey] })
    .returning({ id: notifications.id });
  if (!row) return null; // already existed → nothing to deliver again

  const [user] = await db.select({ isDemo: users.isDemo }).from(users).where(eq(users.id, userId));
  const prefs = settings?.channels ?? { inApp: true, email: false, push: false };
  const channels = n.channels ?? (["in_app", "email", "push"] as const).filter((c) => (c === "in_app" ? true : c === "email" ? prefs.email : prefs.push));
  const rows = channels.map((channel) => ({
    notificationId: row.id,
    userId,
    channel,
    // In-app delivery *is* the stored row; demo sandboxes never send external messages.
    status: channel === "in_app" ? "sent" : user?.isDemo ? "skipped" : "pending",
    sentAt: channel === "in_app" ? new Date() : null,
    lastError: channel !== "in_app" && user?.isDemo ? "Demo accounts do not send email/push." : null,
  }));
  if (rows.length) await db.insert(notificationDeliveries).values(rows).onConflictDoNothing();
  return row;
}

export async function markRead(db: DB, userId: string, id: string | "all") {
  const now = new Date();
  if (id === "all") await db.update(notifications).set({ readAt: now }).where(eq(notifications.userId, userId));
  else await db.update(notifications).set({ readAt: now }).where(and(eq(notifications.userId, userId), eq(notifications.id, id)));
}
