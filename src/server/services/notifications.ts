import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { notificationDeliveries, notifications, pushSubscriptions, type User } from "../db/schema";
import { ApiError } from "../errors";
import { emailConfigured, pushConfigured, supportedPushEndpoint } from "../notifications/channels";
import { queueNotification } from "../notifications/queue";
import { deliverPending } from "../notifications/scheduler";
import type { NotificationDTO } from "@/lib/types";

export async function listNotifications(db: DB, userId: string, limit = 50): Promise<{ items: NotificationDTO[]; unread: number }> {
  const rows = await db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(limit);
  const dels = rows.length ? await db.select().from(notificationDeliveries).where(inArray(notificationDeliveries.notificationId, rows.map((r) => r.id))) : [];
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return {
    unread: Number(n),
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      url: r.url,
      taskId: r.taskId,
      createdAt: r.createdAt.toISOString(),
      readAt: r.readAt?.toISOString() ?? null,
      deliveries: dels.filter((d) => d.notificationId === r.id).map((d) => ({ channel: d.channel, status: d.status, lastError: d.lastError, sentAt: d.sentAt?.toISOString() ?? null })),
    })),
  };
}

/** Send a test notification on one channel and deliver it immediately. */
export async function sendTestNotification(db: DB, user: User, channel: "in_app" | "email" | "push") {
  if (channel === "email" && !emailConfigured()) throw new ApiError(400, "Email isn't configured on this server (SMTP_* variables). See docs/SETUP.md.");
  if (channel === "push" && !pushConfigured()) throw new ApiError(400, "Web Push isn't configured on this server (VAPID keys).");
  if (user.isDemo && channel !== "in_app") throw new ApiError(403, "The sample workspace can only test in-app notifications.", "demo_restricted");
  const n = await queueNotification(db, user.id, {
    kind: "test",
    title: `Test notification (${channel.replace("_", "-")})`,
    body: `If you can read this, ${channel === "in_app" ? "in-app" : channel} notifications work. Sent ${new Date().toLocaleString("en-US", { timeZone: user.timezone })}.`,
    url: "/notifications",
    dedupeKey: `test:${channel}:${Date.now()}`,
    channels: [channel],
  });
  if (channel !== "in_app") await deliverPending(db, new Date(), 20);
  if (!n) return null;
  const [d] = await db.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.notificationId, n.id), eq(notificationDeliveries.channel, channel)));
  return { id: n.id, status: d?.status ?? "unknown", error: d?.lastError ?? null };
}

export const pushSubSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(5).max(100) }),
});

export async function savePushSubscription(db: DB, user: User, sub: z.infer<typeof pushSubSchema>, ua: string | null) {
  if (user.isDemo) throw new ApiError(403, "The sample workspace can't turn on push.", "demo_restricted");
  if (!supportedPushEndpoint(sub.endpoint)) throw new ApiError(400, "Invalid push endpoint.");
  await db
    .insert(pushSubscriptions)
    .values({ userId: user.id, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: ua?.slice(0, 200) ?? null })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: user.id, p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
}

export async function deletePushSubscription(db: DB, userId: string, endpoint: string) {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}
