/**
 * Messages. Each send takes the room's row lock to number it, so every reader sees the same order and
 * a poll for "everything after N" never misses a message committed late. Deleting, removing, holding
 * and releasing bump the same counter, so open chats pick those changes up on their next poll.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { chatBlocks, chatMemberships, chatMessages, chatRooms, type ChatMessage, type User } from "../db/schema";
import { ApiError } from "../errors";
import { rateLimit } from "../security/rate-limit";
import type { ChatMessageDTO, ChatPageDTO, ChatUpdatesDTO } from "@/lib/chat-types";
import { requirePoster, requireReader, roomWrite, visibleRoom } from "./access";
import { HOLD_REASONS, LIMITS } from "./constants";
import { checkMessage, cleanBody, foldForMatch } from "./filter";
import { roomDTO } from "./dto";
import { likeEscape, logAction } from "./util";

const EXCERPT = 120;

interface Row {
  m: ChatMessage;
  name: string | null;
  role: string | null;
}

interface Viewer {
  userId: string;
  moderator: boolean;
  blocked: Set<string>;
}

export async function blockedIds(db: DB, userId: string): Promise<Set<string>> {
  const rows = await db.select({ id: chatBlocks.blockedId }).from(chatBlocks).where(eq(chatBlocks.blockerId, userId));
  return new Set(rows.map((r) => r.id));
}

// A change on another device invalidates cached messages and quotes, even in an idle room.
const blockVersion = (ids: Set<string>) => createHash("sha256").update([...ids].sort().join(",")).digest("hex");

const selectRow = { m: chatMessages, name: chatMemberships.displayName, role: chatMemberships.role };

/** What this viewer may see of a message, or a tombstone telling an open chat to drop it. */
function toDTO(row: Row, v: Viewer, replies: Map<string, Row>): ChatMessageDTO {
  const { m } = row;
  const own = !!m.authorId && m.authorId === v.userId;
  const hidden = m.state === "deleted" || m.state === "removed" || (m.state === "held" && !own && !v.moderator) || (!!m.authorId && v.blocked.has(m.authorId));
  if (hidden) {
    return { id: m.id, seq: m.seq, changedSeq: m.changedSeq, state: m.state === "deleted" ? "deleted" : "removed", body: "", createdAt: m.createdAt.toISOString(), author: null, replyTo: null, held: null, clientId: null };
  }
  const reply = m.replyToId ? replies.get(m.replyToId) : undefined;
  const replyVisible = !!reply && reply.m.state === "visible" && !(reply.m.authorId && v.blocked.has(reply.m.authorId));
  return {
    id: m.id,
    seq: m.seq,
    changedSeq: m.changedSeq,
    state: m.state === "held" ? "held" : "visible",
    body: m.body,
    createdAt: m.createdAt.toISOString(),
    author: m.memberId ? { memberId: m.memberId, name: row.name ?? "", role: row.role === "moderator" ? "moderator" : "member", self: own } : null,
    replyTo: m.replyToId
      ? { id: m.replyToId, name: replyVisible ? reply!.name : null, excerpt: replyVisible ? excerpt(reply!.m.body) : null, available: replyVisible }
      : null,
    held: m.state === "held" ? (v.moderator ? HOLD_REASONS[m.holdReason ?? ""] ?? "Held" : "review") : null,
    clientId: own ? m.clientId : null,
  };
}

const excerpt = (body: string) => {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT ? `${flat.slice(0, EXCERPT - 1)}…` : flat;
};

async function withReplies(db: DB, rows: Row[], v: Viewer): Promise<ChatMessageDTO[]> {
  const ids = [...new Set(rows.map((r) => r.m.replyToId).filter((id): id is string => !!id))];
  const replies = new Map<string, Row>();
  if (ids.length) {
    const found = await db.select(selectRow).from(chatMessages).leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId)).where(and(eq(chatMessages.roomId, rows[0].m.roomId), inArray(chatMessages.id, ids)));
    for (const r of found) replies.set(r.m.id, r);
  }
  return rows.map((r) => toDTO(r, v, replies));
}

/** Messages a reader may see: visible ones, and held ones that are theirs or that they moderate. */
function readable(roomId: string, v: Viewer) {
  const blocked = [...v.blocked];
  return and(
    eq(chatMessages.roomId, roomId),
    v.moderator ? inArray(chatMessages.state, ["visible", "held"]) : or(eq(chatMessages.state, "visible"), and(eq(chatMessages.state, "held"), eq(chatMessages.authorId, v.userId))),
    blocked.length ? or(sql`${chatMessages.authorId} is null`, sql`${chatMessages.authorId} not in (${sql.join(blocked.map((id) => sql`${id}::uuid`), sql`, `)})`) : undefined,
  );
}

export async function listMessages(db: DB, user: User, roomId: string, opts: { before?: number; limit?: number } = {}): Promise<ChatPageDTO> {
  const a = await requireReader(db, user, roomId);
  const v: Viewer = { userId: user.id, moderator: a.isModerator, blocked: await blockedIds(db, user.id) };
  const limit = Math.min(Math.max(opts.limit ?? LIMITS.historyPage, 1), 100);
  const rows = await db
    .select(selectRow)
    .from(chatMessages)
    .leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId))
    .where(and(readable(roomId, v), opts.before ? lt(chatMessages.seq, opts.before) : undefined))
    .orderBy(desc(chatMessages.seq))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return { messages: await withReplies(db, page, v), blockVersion: blockVersion(v.blocked), hasMore, lastEventSeq: a.room.lastEventSeq };
}

/** Everything that changed after `since`: new messages, and deletions, holds and releases as tombstones or messages. */
export async function messageUpdates(db: DB, user: User, roomId: string, since: number): Promise<ChatUpdatesDTO> {
  const a = await visibleRoom(db, user, roomId);
  const room = roomDTO(a);
  if (!a.canRead || !a.member) return { messages: [], lastEventSeq: since, reset: false, room, blockVersion: "" };
  const v: Viewer = { userId: user.id, moderator: a.isModerator, blocked: await blockedIds(db, user.id) };
  const version = blockVersion(v.blocked);
  const last = a.room.lastEventSeq;
  if (!Number.isInteger(since) || since < 0 || since > last) return { messages: [], lastEventSeq: last, reset: true, room, blockVersion: version };
  if (since === last) return { messages: [], lastEventSeq: last, reset: false, room, blockVersion: version };
  const rows = await db
    .select(selectRow)
    .from(chatMessages)
    .leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId))
    .where(and(eq(chatMessages.roomId, roomId), gt(chatMessages.changedSeq, since), sql`${chatMessages.changedSeq} <= ${last}`))
    .orderBy(chatMessages.changedSeq, chatMessages.seq)
    .limit(LIMITS.updatesMax + 1);
  if (rows.length > LIMITS.updatesMax) return { messages: [], lastEventSeq: last, reset: true, room, blockVersion: version };
  return { messages: await withReplies(db, rows, v), lastEventSeq: last, reset: false, room, blockVersion: version };
}

export const sendSchema = z.object({
  body: z.string().max(LIMITS.messageMax * 2),
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid message key."),
  replyToId: z.string().uuid().nullish(),
});

const hashBody = (body: string) => createHash("sha256").update(foldForMatch(body)).digest("hex");

async function existingSend(db: DB, user: User, roomId: string, clientId: string): Promise<ChatMessageDTO | null> {
  const [row] = await db
    .select(selectRow)
    .from(chatMessages)
    .leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId))
    .where(and(eq(chatMessages.authorId, user.id), eq(chatMessages.clientId, clientId)));
  if (!row) return null;
  // A key is the sender's own: reusing it for another chat is a client bug, not a resend.
  if (row.m.roomId !== roomId) throw new ApiError(409, "This message key was already used.", "client_id_reused");
  const [dto] = await withReplies(db, [row], { userId: user.id, moderator: false, blocked: await blockedIds(db, user.id) });
  return dto;
}

export async function sendMessage(db: DB, user: User, roomId: string, input: z.infer<typeof sendSchema>): Promise<ChatMessageDTO> {
  await requirePoster(db, user, roomId);
  const again = await existingSend(db, user, roomId, input.clientId);
  if (again) return again;
  await rateLimit(db, `chat-send:${user.id}:${roomId}`, 8, 20);
  await rateLimit(db, `chat-send-hour:${user.id}`, 200, 3600);
  return roomWrite(db, user, roomId, async (db, user) => {
    const a = await requirePoster(db, user, roomId);
    const retry = await existingSend(db, user, roomId, input.clientId);
    if (retry) return retry;
    const body = cleanBody(input.body);
    const verdict = checkMessage(body);
    if (verdict.action === "block") throw new ApiError(422, verdict.message, `blocked_${verdict.code}`);
    const bodyHash = hashBody(body);
    const now = new Date();
    const [repeat] = await db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.authorId, user.id), eq(chatMessages.roomId, roomId), eq(chatMessages.bodyHash, bodyHash), gt(chatMessages.createdAt, new Date(now.getTime() - 2 * 60_000)), inArray(chatMessages.state, ["visible", "held"])))
      .limit(1);
    if (repeat) throw new ApiError(409, "You just sent this.", "duplicate");
    let holdReason: string | null = verdict.action === "hold" ? verdict.code : null;
    if (!holdReason && body.length >= 20) {
      const [elsewhere] = await db
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(and(eq(chatMessages.authorId, user.id), ne(chatMessages.roomId, roomId), eq(chatMessages.bodyHash, bodyHash), gt(chatMessages.createdAt, new Date(now.getTime() - 30 * 60_000))))
        .limit(1);
      if (elsewhere) holdReason = "cross_posting";
    }
    let replyToId: string | null = null;
    if (input.replyToId) {
      const [target] = await db.select({ id: chatMessages.id, state: chatMessages.state, authorId: chatMessages.authorId }).from(chatMessages).where(and(eq(chatMessages.id, input.replyToId), eq(chatMessages.roomId, roomId)));
      if (!target || target.state !== "visible" || (target.authorId && (await blockedIds(db, user.id)).has(target.authorId))) throw new ApiError(409, "That message is no longer available.", "reply_gone");
      replyToId = target.id;
    }
    const [r] = await db
      .update(chatRooms)
      .set({ lastEventSeq: sql`${chatRooms.lastEventSeq} + 1`, ...(holdReason ? {} : { lastMessageAt: now }) })
      .where(and(eq(chatRooms.id, roomId), eq(chatRooms.status, "open")))
      .returning({ seq: chatRooms.lastEventSeq });
    if (!r) throw new ApiError(403, "This chat is read-only.", "read_only");
    await db
      .insert(chatMessages)
      .values({ roomId, memberId: a.member.id, authorId: user.id, seq: r.seq, changedSeq: r.seq, body, bodyHash, clientId: input.clientId, replyToId, state: holdReason ? "held" : "visible", holdReason, createdAt: now });
    await db.update(chatMemberships).set({ lastReadSeq: sql`greatest(${chatMemberships.lastReadSeq}, ${r.seq})` }).where(eq(chatMemberships.id, a.member.id));
    return (await existingSend(db, user, roomId, input.clientId))!;
  });
}

/** Bump the room's counter and stamp a message with it, so open chats see the change. Returns false if nothing changed. */
export async function changeMessage(db: DB, messageId: string, patch: { state: "visible" | "held" | "deleted" | "removed"; holdReason?: string | null; by: string | null; from?: string[] }): Promise<boolean> {
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    const [msg] = await tx.select({ roomId: chatMessages.roomId, state: chatMessages.state }).from(chatMessages).where(eq(chatMessages.id, messageId));
    if (!msg || (patch.from && !patch.from.includes(msg.state)) || msg.state === patch.state) return false;
    const [r] = await tx.update(chatRooms).set({ lastEventSeq: sql`${chatRooms.lastEventSeq} + 1` }).where(eq(chatRooms.id, msg.roomId)).returning({ seq: chatRooms.lastEventSeq });
    const wipe = patch.state === "deleted" || patch.state === "removed";
    const done = await tx
      .update(chatMessages)
      .set({
        state: patch.state,
        holdReason: patch.state === "held" ? (patch.holdReason ?? null) : null,
        changedSeq: r.seq,
        changedAt: new Date(),
        changedBy: patch.by,
        ...(wipe ? { body: "", bodyHash: null } : {}),
      })
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.state, msg.state)))
      .returning({ id: chatMessages.id });
    return done.length > 0;
  });
}

export async function deleteMessage(db: DB, user: User, roomId: string, messageId: string): Promise<{ ok: true }> {
  const a = await requireReader(db, user, roomId);
  const [row] = await db.select(selectRow).from(chatMessages).leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId)).where(and(eq(chatMessages.id, messageId), eq(chatMessages.roomId, roomId)));
  if (!row) throw new ApiError(404, "Message not found.");
  const m = row.m;
  if (m.state === "deleted" || m.state === "removed") return { ok: true };
  if (m.authorId === user.id) {
    await changeMessage(db, m.id, { state: "deleted", by: user.id, from: ["visible", "held"] });
    return { ok: true };
  }
  if (!a.isModerator) throw new ApiError(403, "You can only delete your own messages.", "forbidden");
  const changed = await changeMessage(db, m.id, { state: "removed", by: user.id, from: ["visible", "held"] });
  if (changed) {
    await logAction(db, { actorId: user.id, action: "message.remove", roomId, targetUserId: m.authorId, messageId: m.id, details: { text: m.body, author: row.name } });
  }
  return { ok: true };
}

export async function markRead(db: DB, user: User, roomId: string, seq: number): Promise<{ lastReadSeq: number }> {
  const a = await requireReader(db, user, roomId);
  const upTo = Math.min(Math.max(0, Math.floor(seq)), a.room.lastEventSeq);
  const [row] = await db
    .update(chatMemberships)
    .set({ lastReadSeq: sql`greatest(${chatMemberships.lastReadSeq}, ${upTo})` })
    .where(eq(chatMemberships.id, a.member.id))
    .returning({ lastReadSeq: chatMemberships.lastReadSeq });
  return { lastReadSeq: row?.lastReadSeq ?? a.member.lastReadSeq };
}

export async function searchMessages(db: DB, user: User, roomId: string, query: string): Promise<{ messages: ChatMessageDTO[] }> {
  const a = await requireReader(db, user, roomId);
  const q = query.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (q.length < 2 || q.length > 100) return { messages: [] };
  await rateLimit(db, `chat-search:${user.id}`, 30, 60);
  const v: Viewer = { userId: user.id, moderator: a.isModerator, blocked: await blockedIds(db, user.id) };
  const rows = await db
    .select(selectRow)
    .from(chatMessages)
    .leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId))
    .where(and(readable(roomId, v), sql`${chatMessages.body} ilike ${`%${likeEscape(q)}%`}`))
    .orderBy(desc(chatMessages.seq))
    .limit(LIMITS.searchMax);
  return { messages: await withReplies(db, rows, v) };
}
