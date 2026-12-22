/** What students can do about other students: report a message, block someone, write to the moderators. */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { chatBans, chatBlocks, chatMemberships, chatMessages, chatReports, chatRooms, users, type User } from "../db/schema";
import { ApiError } from "../errors";
import { rateLimit } from "../security/rate-limit";
import type { ChatBlockDTO, ChatMemberDTO } from "@/lib/chat-types";
import { membershipValid, requireReader, roomWrite, visibleRoom } from "./access";
import { LIMITS, REPORT_HOLD_THRESHOLD, REPORT_REASONS } from "./constants";
import { blockedIds, changeMessage } from "./messages";
import { banFingerprint, emailDomain } from "./names";
import { roomLabel } from "./util";

const note = z
  .string()
  .max(LIMITS.noteMax)
  .transform((s) => s.trim())
  .nullish();

export const reportSchema = z.object({
  reason: z.enum(Object.keys(REPORT_REASONS) as [keyof typeof REPORT_REASONS, ...Array<keyof typeof REPORT_REASONS>]),
  note,
  block: z.boolean().optional(),
});

export async function reportMessage(db: DB, user: User, roomId: string, messageId: string, input: z.infer<typeof reportSchema>): Promise<{ ok: true; blocked: boolean }> {
  await rateLimit(db, `chat-report:${user.id}`, 30, 86_400);
  return roomWrite(db, user, roomId, async (db, user) => {
    await requireReader(db, user, roomId);
    const [row] = await db
      .select({ m: chatMessages, name: chatMemberships.displayName })
      .from(chatMessages)
      .leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId))
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.roomId, roomId)));
    if (!row || row.m.state !== "visible") throw new ApiError(404, "This message is no longer available.", "gone");
    if (row.m.authorId === user.id) throw new ApiError(400, "You can’t report your own message.");
    await db
      .insert(chatReports)
      .values({
        roomId,
        messageId,
        reporterId: user.id,
        subjectUserId: row.m.authorId,
        kind: "message",
        reason: input.reason,
        note: input.note || null,
        messageSnapshot: row.m.body,
        subjectName: row.name,
      })
      .onConflictDoNothing({ target: [chatReports.messageId, chatReports.reporterId] });
    // Several members reporting the same message hide it until a moderator looks.
    const [{ n }] = await db
      .select({ n: sql<number>`count(distinct ${chatReports.reporterId})::int` })
      .from(chatReports)
      .where(and(eq(chatReports.messageId, messageId), eq(chatReports.status, "open")));
    if (Number(n) >= REPORT_HOLD_THRESHOLD) await changeMessage(db, messageId, { state: "held", holdReason: "reports", by: null, from: ["visible"] });
    let blocked = false;
    if (input.block && row.m.memberId) {
      await blockMember(db, user, roomId, row.m.memberId);
      blocked = true;
    }
    return { ok: true, blocked } as const;
  });
}

export async function blockMember(db: DB, user: User, roomId: string, memberId: string): Promise<{ ok: true }> {
  await requireReader(db, user, roomId);
  const [target] = await db.select().from(chatMemberships).where(and(eq(chatMemberships.id, memberId), eq(chatMemberships.roomId, roomId)));
  if (!target) throw new ApiError(404, "Member not found.");
  if (target.userId === user.id) throw new ApiError(400, "You can’t block yourself.");
  await rateLimit(db, `chat-block:${user.id}`, 30, 3600);
  await db.insert(chatBlocks).values({ blockerId: user.id, blockedId: target.userId, blockedName: target.displayName, roomId }).onConflictDoNothing({ target: [chatBlocks.blockerId, chatBlocks.blockedId] });
  return { ok: true };
}

export async function listBlocks(db: DB, user: User): Promise<ChatBlockDTO[]> {
  const rows = await db
    .select({ b: chatBlocks, room: chatRooms })
    .from(chatBlocks)
    .leftJoin(chatRooms, eq(chatRooms.id, chatBlocks.roomId))
    .where(eq(chatBlocks.blockerId, user.id))
    .orderBy(desc(chatBlocks.createdAt));
  return rows.map(({ b, room }) => ({ id: b.id, name: b.blockedName, room: room ? roomLabel(room) : null, createdAt: b.createdAt.toISOString() }));
}

export async function unblock(db: DB, user: User, blockId: string): Promise<{ ok: true }> {
  if (!/^[0-9a-f-]{36}$/i.test(blockId)) throw new ApiError(404, "Not found.");
  await db.delete(chatBlocks).where(and(eq(chatBlocks.id, blockId), eq(chatBlocks.blockerId, user.id)));
  return { ok: true };
}

/** Unblock by room member, for the member list. */
export async function unblockMember(db: DB, user: User, roomId: string, memberId: string): Promise<{ ok: true }> {
  await requireReader(db, user, roomId);
  const [target] = await db.select({ userId: chatMemberships.userId }).from(chatMemberships).where(and(eq(chatMemberships.id, memberId), eq(chatMemberships.roomId, roomId)));
  if (target) await db.delete(chatBlocks).where(and(eq(chatBlocks.blockerId, user.id), eq(chatBlocks.blockedId, target.userId)));
  return { ok: true };
}

export async function roomMembers(db: DB, user: User, roomId: string): Promise<{ members: ChatMemberDTO[] }> {
  const a = await requireReader(db, user, roomId);
  const blocked = await blockedIds(db, user.id);
  const now = new Date();
  const candidates = await db
    .select({ member: chatMemberships, email: users.email, emailVerifiedAt: users.emailVerifiedAt })
    .from(chatMemberships)
    .innerJoin(users, eq(users.id, chatMemberships.userId))
    .where(and(eq(chatMemberships.roomId, roomId), eq(chatMemberships.status, "active"), eq(users.isDemo, false)))
    .orderBy(sql`${chatMemberships.role} = 'moderator' desc`, sql`lower(${chatMemberships.displayName})`);
  const bans = await db.select({ id: chatBans.userId, hash: chatBans.emailHash }).from(chatBans)
    .where(and(isNull(chatBans.liftedAt), or(isNull(chatBans.expiresAt), gt(chatBans.expiresAt, now))));
  const bannedIds = new Set(bans.map((b) => b.id));
  const bannedEmails = new Set(bans.map((b) => b.hash));
  const rows = candidates.filter(({ member, email, emailVerifiedAt }) =>
    membershipValid(member, { email, emailVerifiedAt }, a.room, now)
    && a.institution.emailDomains.includes(emailDomain(email))
    && !bannedIds.has(member.userId) && (!bans.length || !bannedEmails.has(banFingerprint(email)))
  ).map(({ member }) => member);
  return {
    members: rows.map((m) => ({
      id: m.id,
      name: m.displayName,
      role: m.role === "moderator" ? "moderator" : "member",
      self: m.userId === user.id,
      blocked: blocked.has(m.userId),
      silencedUntil: a.isModerator && m.silencedUntil && m.silencedUntil > now ? m.silencedUntil.toISOString() : null,
    })),
  };
}

export const contactSchema = z.object({ note: z.string().trim().min(5, "Write a few words.").max(LIMITS.noteMax) });

/** A note to the chat's moderators: questions, appeals after a decline or a removal. */
export async function contactModerators(db: DB, user: User, roomId: string, text: string): Promise<{ ok: true }> {
  const a = await visibleRoom(db, user, roomId);
  if (!a.canContact) throw new ApiError(403, "You can’t contact this chat’s moderators.", "not_allowed");
  await rateLimit(db, `chat-contact:${user.id}`, 5, 86_400);
  await db.insert(chatReports).values({ roomId, reporterId: user.id, kind: "contact", reason: "contact", note: text, subjectUserId: null });
  return { ok: true };
}
