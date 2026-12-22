import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { notificationDeliveries, notifications, pushSubscriptions, sessions, userSettings, type User } from "../db/schema";
import { sha256 } from "../security/crypto";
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
  if (channel === "email" && !emailConfigured()) throw new ApiError(400, "Email isn't available yet.");
  if (channel === "push" && !pushConfigured()) throw new ApiError(400, "Browser notifications aren't available yet.");
  if (user.isDemo && channel !== "in_app") throw new ApiError(403, "The sample workspace can only test in-app notifications.", "demo_restricted");
  const n = await queueNotification(db, user.id, {
    kind: "test",
    title: `Test notification (${channel.replace("_", "-")})`,
    body: `If you can read this, ${channel === "in_app" ? "in-app" : channel} notifications work. Sent ${new Date().toLocaleString("en-US", { timeZone: user.timezone })}.`,
    url: "/notifications",
    dedupeKey: `test:${channel}:${Date.now()}`,
    channels: [channel],
  });
  if (channel !== "in_app") await deliverPending(db, undefined, 20);
  if (!n) return null;
  const [d] = await db.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.notificationId, n.id), eq(notificationDeliveries.channel, channel)));
  return { id: n.id, status: d?.status ?? "unknown", error: d?.lastError ?? null };
}

export const pushSubSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(5).max(100) }),
});

// Opaque row ID. Allows logout to detach this browser even if its push API is unavailable.
export const PUSH_COOKIE = "dr_push";

export const pushStatusSchema = z.object({
  subscription: pushSubSchema,
  subscriptionId: z.uuid().optional(),
  accountId: z.uuid().optional(),
});

/** The worker checks a delivery without extending the lifetime of an unattended login. */
export async function browserPushStatus(db: DB, token: string | undefined, check: z.infer<typeof pushStatusSchema>) {
  const off = { registered: false, enabled: false };
  if (!token || token.length > 100) return off;
  const { endpoint, keys } = check.subscription;
  const [row] = await db
    .select({ channels: userSettings.channels })
    .from(sessions)
    .innerJoin(pushSubscriptions, eq(pushSubscriptions.userId, sessions.userId))
    .innerJoin(userSettings, eq(userSettings.userId, sessions.userId))
    .where(and(
      eq(sessions.id, sha256(token)), gt(sessions.expiresAt, new Date()),
      check.accountId ? eq(sessions.userId, check.accountId) : undefined,
      check.subscriptionId ? eq(pushSubscriptions.id, check.subscriptionId) : undefined,
      eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.auth, keys.auth), eq(pushSubscriptions.p256dh, keys.p256dh),
    ));
  return row ? { registered: true, enabled: row.channels.push && pushConfigured() } : off;
}

export async function savePushSubscription(db: DB, user: User, sub: z.infer<typeof pushSubSchema>, ua: string | null, token: string | undefined) {
  if (user.isDemo) throw new ApiError(403, "The sample workspace can't turn on push.", "demo_restricted");
  if (!pushConfigured()) throw new ApiError(400, "Browser notifications aren't available yet.");
  if (!supportedPushEndpoint(sub.endpoint)) throw new ApiError(400, "Invalid push endpoint.");
  return db.transaction(async (tx) => {
    // Serialize with logout. A slow registration must not restore an endpoint after sign-out.
    const [active] = await tx.select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.id, sha256(token ?? "")), eq(sessions.userId, user.id), gt(sessions.expiresAt, new Date()))).for("share");
    if (!active) throw new ApiError(401, "Please sign in.", "unauthenticated");
    // Register this device and enable delivery together, preserving the other channels.
    await tx.update(userSettings).set({ channels: sql`jsonb_set(${userSettings.channels}, '{push}', 'true')`, updatedAt: new Date() }).where(eq(userSettings.userId, user.id));
    const details = { p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: ua?.slice(0, 200) ?? null };
    const [saved] = await tx.insert(pushSubscriptions)
      .values({ userId: user.id, endpoint: sub.endpoint, ...details })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: details, setWhere: eq(pushSubscriptions.userId, user.id) })
      .returning({ id: pushSubscriptions.id });
    if (!saved) throw new ApiError(409, "Turn off notifications for this site, then try again.");
    return saved.id;
  });
}

export async function deletePushSubscription(db: DB, userId: string, endpoint?: string, cookieId?: string) {
  const target = endpoint ? eq(pushSubscriptions.endpoint, endpoint) : cookieId && z.uuid().safeParse(cookieId).success ? eq(pushSubscriptions.id, cookieId) : null;
  if (!target) return;
  await db.transaction(async (tx) => {
    await tx.select({ id: userSettings.userId }).from(userSettings).where(eq(userSettings.userId, userId)).for("update");
    const removed = await tx.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), target)).returning({ id: pushSubscriptions.id });
    if (!removed.length) return;
    const [other] = await tx.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).limit(1);
    if (!other) await tx.update(userSettings).set({ channels: sql`jsonb_set(${userSettings.channels}, '{push}', 'false')`, updatedAt: new Date() }).where(eq(userSettings.userId, userId));
  });
}
