/**
 * Retention for class chats, run from the scheduler's tick:
 * - requests still waiting when a room stops taking members expire;
 * - moderation evidence (reported and removed text) is wiped 180 days after it was handled;
 * - a year after a term ends its messages, memberships and requests are deleted and the room archived;
 * - decided requests older than a year are deleted.
 */
import { and, eq, inArray, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { chatApplications, chatMemberships, chatMessages, chatModerationActions, chatReports, chatRooms } from "../db/schema";
import { EVIDENCE_RETENTION_DAYS, MESSAGE_RETENTION_DAYS, READ_ONLY_AFTER_DAYS } from "./constants";

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export async function chatMaintenance(db: DB, now = new Date()) {
  // A room is read-only from its last day + 1 + READ_ONLY_AFTER_DAYS, so on or after this date it has ended.
  const endedBy = isoDay(new Date(now.getTime() - (READ_ONLY_AFTER_DAYS + 1) * DAY));
  const notTaking = db.select({ id: chatRooms.id }).from(chatRooms).where(or(ne(chatRooms.status, "open"), lte(chatRooms.endsOn, endedBy)));
  const expired = await db
    .update(chatApplications)
    .set({ status: "expired", decidedAt: now, updatedAt: now })
    .where(and(eq(chatApplications.status, "pending"), inArray(chatApplications.roomId, notTaking)))
    .returning({ id: chatApplications.id });

  const evidenceCutoff = new Date(now.getTime() - EVIDENCE_RETENTION_DAYS * DAY);
  const wipedReports = await db
    .update(chatReports)
    .set({ messageSnapshot: null, note: null, resolutionNote: null })
    .where(and(ne(chatReports.status, "open"), lt(chatReports.resolvedAt, evidenceCutoff), or(isNotNull(chatReports.messageSnapshot), isNotNull(chatReports.note), isNotNull(chatReports.resolutionNote))))
    .returning({ id: chatReports.id });
  const wipedActions = await db
    .update(chatModerationActions)
    .set({ details: sql`${chatModerationActions.details} - 'text' - 'note' - 'reason'` })
    .where(and(lt(chatModerationActions.createdAt, evidenceCutoff), sql`(${chatModerationActions.details} ?| array['text', 'note', 'reason'])`))
    .returning({ id: chatModerationActions.id });

  const retiredBy = isoDay(new Date(now.getTime() - MESSAGE_RETENTION_DAYS * DAY));
  const old = await db.select({ id: chatRooms.id }).from(chatRooms).where(lte(chatRooms.endsOn, retiredBy));
  let retiredRooms = 0;
  for (const { id } of old) {
    const [hasData] = await db.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.roomId, id)).limit(1);
    const [hasMembers] = await db.select({ id: chatMemberships.id }).from(chatMemberships).where(eq(chatMemberships.roomId, id)).limit(1);
    const [hasRequests] = await db.select({ id: chatApplications.id }).from(chatApplications).where(eq(chatApplications.roomId, id)).limit(1);
    const [room] = await db.select({ status: chatRooms.status }).from(chatRooms).where(eq(chatRooms.id, id));
    if (!hasData && !hasMembers && !hasRequests && room?.status === "archived") continue;
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as DB;
      await tx.delete(chatMessages).where(eq(chatMessages.roomId, id));
      await tx.delete(chatMemberships).where(eq(chatMemberships.roomId, id));
      await tx.delete(chatApplications).where(eq(chatApplications.roomId, id));
      await tx.update(chatRooms).set({ status: "archived", pinnedNotice: null, pinnedAt: null, updatedAt: now }).where(eq(chatRooms.id, id));
    });
    retiredRooms++;
  }

  const decidedCutoff = new Date(now.getTime() - 365 * DAY);
  const dropped = await db
    .delete(chatApplications)
    .where(and(ne(chatApplications.status, "pending"), lt(chatApplications.decidedAt, decidedCutoff)))
    .returning({ id: chatApplications.id });

  return { expiredRequests: expired.length, wipedReports: wipedReports.length, wipedActions: wipedActions.length, retiredRooms, droppedRequests: dropped.length };
}
