/**
 * Class chat notifications are about access only (approved, declined, removed, confirm enrollment).
 * Messages never become notifications, and no notification carries message text.
 */
import { eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { userSettings } from "../db/schema";
import { queueNotification } from "../notifications/queue";

export async function notifyChat(db: DB, userId: string, n: { title: string; body: string; roomId: string; dedupeKey: string }) {
  const [settings] = await db.select({ channels: userSettings.channels }).from(userSettings).where(eq(userSettings.userId, userId));
  // In the app, and as a push when the student turned push on. Never by email.
  const channels: Array<"in_app" | "push"> = settings?.channels?.push ? ["in_app", "push"] : ["in_app"];
  await queueNotification(db, userId, { kind: "chat", title: n.title, body: n.body, url: `/chats/${n.roomId}`, dedupeKey: n.dedupeKey, channels });
}
