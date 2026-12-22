/** Class chat parts of account deletion and data export. */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { chatApplications, chatBlocks, chatMemberships, chatMessages, chatReports, chatRooms } from "../db/schema";
import { roomLabel } from "./util";

/**
 * Before the account row is deleted: empty the student's messages and stamp each room's counter, so
 * chats open on other devices drop them on their next update. Deleting the user then removes
 * memberships, requests, blocks and links; the emptied rows lose their author.
 */
export async function retireChatAccount(db: DB, userId: string) {
  const rooms = await db
    .selectDistinct({ roomId: chatMessages.roomId })
    .from(chatMessages)
    .where(and(eq(chatMessages.authorId, userId), inArray(chatMessages.state, ["visible", "held"])))
    .orderBy(chatMessages.roomId);
  for (const { roomId } of rooms) {
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as DB;
      const [r] = await tx.update(chatRooms).set({ lastEventSeq: sql`${chatRooms.lastEventSeq} + 1` }).where(eq(chatRooms.id, roomId)).returning({ seq: chatRooms.lastEventSeq });
      await tx
        .update(chatMessages)
        .set({ state: "deleted", body: "", bodyHash: null, holdReason: null, changedSeq: r.seq, changedAt: new Date(), changedBy: null })
        .where(and(eq(chatMessages.roomId, roomId), eq(chatMessages.authorId, userId), inArray(chatMessages.state, ["visible", "held"])));
    });
  }
}

/** The student's own class chat data: no other student's messages, names or addresses. A block says when, not whom. */
export async function exportChatData(db: DB, userId: string) {
  const memberships = await db
    .select({ m: chatMemberships, room: chatRooms })
    .from(chatMemberships)
    .innerJoin(chatRooms, eq(chatRooms.id, chatMemberships.roomId))
    .where(eq(chatMemberships.userId, userId));
  const requests = await db
    .select({ a: chatApplications, room: chatRooms })
    .from(chatApplications)
    .innerJoin(chatRooms, eq(chatRooms.id, chatApplications.roomId))
    .where(eq(chatApplications.userId, userId))
    .orderBy(desc(chatApplications.createdAt));
  const messages = await db
    .select({ m: chatMessages, room: chatRooms })
    .from(chatMessages)
    .innerJoin(chatRooms, eq(chatRooms.id, chatMessages.roomId))
    .where(and(eq(chatMessages.authorId, userId), inArray(chatMessages.state, ["visible", "held"])))
    .orderBy(chatMessages.createdAt);
  const reports = await db
    .select({ r: chatReports, room: chatRooms })
    .from(chatReports)
    .innerJoin(chatRooms, eq(chatRooms.id, chatReports.roomId))
    .where(eq(chatReports.reporterId, userId))
    .orderBy(desc(chatReports.createdAt));
  const blocks = await db.select().from(chatBlocks).where(eq(chatBlocks.blockerId, userId));
  return {
    memberships: memberships.map(({ m, room }) => ({
      chat: roomLabel(room),
      displayName: m.displayName,
      role: m.role,
      status: m.status,
      schoolEmail: m.verifiedEmail,
      verifiedAt: m.verifiedAt,
      verifiedUntil: m.verifiedUntil,
      joinedAt: m.joinedAt,
      endedAt: m.endedAt,
      notificationsMuted: m.notificationsMuted,
    })),
    requests: requests.map(({ a, room }) => ({
      chat: roomLabel(room),
      reference: a.reference,
      kind: a.kind,
      status: a.status,
      displayName: a.displayName,
      section: a.section,
      schoolEmail: a.schoolEmail,
      rulesVersion: a.rulesVersion,
      createdAt: a.createdAt,
      decidedAt: a.decidedAt,
      reason: a.rejectionReason,
      note: a.rejectionNote,
    })),
    messages: messages.map(({ m, room }) => ({ chat: roomLabel(room), text: m.body, state: m.state, createdAt: m.createdAt })),
    reports: reports.map(({ r, room }) => ({ chat: roomLabel(room), kind: r.kind, reason: r.reason, note: r.note, status: r.status, createdAt: r.createdAt, resolvedAt: r.resolvedAt })),
    blocks: blocks.map((b) => ({ createdAt: b.createdAt })),
  };
}
