/**
 * Creating notifications. Idempotent by construction: (user_id, dedupe_key) is unique, so the
 * same reminder/alert can be "created" any number of times by retries or concurrent workers and
 * only one row (and one delivery per channel) will ever exist.
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { notificationDeliveries, notifications, userSettings, users } from "../db/schema";

export type NotificationKind = "reminder" | "digest" | "overdue" | "change" | "new_task" | "conflict" | "sync_error" | "test";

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

export async function queueNotification(db: DB, userId: string, n: NewNotification): Promise<{ id: string } | null> {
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

  const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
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
