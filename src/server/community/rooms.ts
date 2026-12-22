/** Class chats as a student sees them: the list, finding a course's chat, asking to join, leaving. */
import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import {
  chatApplications,
  chatCourseLinks,
  chatInstitutions,
  chatMemberships,
  chatRooms,
  courses,
  terms,
  type ChatApplication,
  type ChatInstitution,
  type ChatMembership,
  type ChatRoom,
  type User,
} from "../db/schema";
import { ApiError } from "../errors";
import { rateLimit } from "../security/rate-limit";
import type { ChatDirectoryDTO, ChatHomeDTO, ChatListItemDTO, ChatRoomDTO, CourseChatDTO } from "@/lib/chat-types";
import { activeBan, computeAccess, eligibility, roomAccess, roomPhase, roomWrite, staffScope, visibleRoom, type Access, type RoomAccess } from "./access";
import { CHAT_RULES_VERSION, LIMITS, MAX_DECLINES, READ_ONLY_AFTER_DAYS } from "./constants";
import { checkDisplayName } from "./filter";
import { referenceCode, roomCourseCode } from "./names";
import { iso, likeEscape, roomTermLabel, rowsOf } from "./util";
import { nameAvailable } from "./review";
import { roomDTO } from "./dto";
export { roomDTO, requestDTO } from "./dto";

function listItem(room: ChatRoom, institution: ChatInstitution, a: Access, member: ChatMembership | null, unread = 0): ChatListItemDTO {
  return {
    id: room.id,
    courseCode: room.courseCode,
    courseTitle: room.courseTitle,
    termLabel: roomTermLabel(room),
    school: institution.name,
    phase: a.phase,
    state: a.state,
    unread: a.canRead ? unread : 0,
    muted: !!member?.notificationsMuted,
    lastMessageAt: a.canRead ? iso(room.lastMessageAt) : null,
  };
}

/** Unread messages per room for one student: visible, from others, not from anyone they blocked. */
export async function unreadByRoom(db: DB, userId: string, roomIds: string[]): Promise<Map<string, number>> {
  if (!roomIds.length) return new Map();
  const res = await db.execute(sql`
    select m.room_id as "roomId", count(*)::int as n
    from chat_messages m
    join chat_memberships cm on cm.room_id = m.room_id and cm.user_id = ${userId}
    where m.room_id in (${sql.join(roomIds.map((id) => sql`${id}::uuid`), sql`, `)})
      and m.seq > cm.last_read_seq
      and m.state = 'visible'
      and m.author_id is distinct from ${userId}::uuid
      and not exists (select 1 from chat_blocks b where b.blocker_id = ${userId}::uuid and b.blocked_id = m.author_id)
    group by m.room_id`);
  return new Map(rowsOf<{ roomId: string; n: number }>(res).map((r) => [r.roomId, Number(r.n)]));
}

interface Known {
  room: ChatRoom;
  institution: ChatInstitution;
  member: ChatMembership | null;
  requests: ChatApplication[];
}

/** Every room the student has a membership or a request in, with what they can do there. */
async function knownRooms(db: DB, user: User, roomIds?: string[]): Promise<Known[]> {
  if (roomIds && !roomIds.length) return [];
  const members = await db
    .select({ member: chatMemberships, room: chatRooms, institution: chatInstitutions })
    .from(chatMemberships)
    .innerJoin(chatRooms, eq(chatRooms.id, chatMemberships.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(and(eq(chatMemberships.userId, user.id), roomIds ? inArray(chatMemberships.roomId, roomIds) : undefined));
  const requests = await db
    .select({ request: chatApplications, room: chatRooms, institution: chatInstitutions })
    .from(chatApplications)
    .innerJoin(chatRooms, eq(chatRooms.id, chatApplications.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(and(eq(chatApplications.userId, user.id), roomIds ? inArray(chatApplications.roomId, roomIds) : undefined))
    .orderBy(desc(chatApplications.createdAt))
    .limit(500);
  const map = new Map<string, Known>();
  for (const m of members) map.set(m.room.id, { room: m.room, institution: m.institution, member: m.member, requests: [] });
  for (const r of requests) {
    const k = map.get(r.room.id) ?? { room: r.room, institution: r.institution, member: null, requests: [] };
    k.requests.push(r.request);
    map.set(r.room.id, k);
  }
  return [...map.values()];
}

const LISTED = new Set(["member", "pending", "rejected", "reverify", "email_changed", "removed"]);

export async function chatHome(db: DB, user: User): Promise<ChatHomeDTO> {
  const now = new Date();
  const elig = await eligibility(db, user, now);
  if (user.isDemo) return { rooms: [], ineligible: "demo", schools: [], staff: false };
  const banned = elig.reason === "banned";
  const known = await knownRooms(db, user);
  const items = known
    .map((k) => ({ k, a: computeAccess({ user, room: k.room, institution: k.institution, member: k.member, requests: k.requests, banned, now }) }))
    .filter(({ a }) => LISTED.has(a.state));
  const unread = await unreadByRoom(db, user.id, items.filter(({ a }) => a.canRead).map(({ k }) => k.room.id));
  const rooms = items
    .map(({ k, a }) => listItem(k.room, k.institution, a, k.member, unread.get(k.room.id) ?? 0))
    .sort((x, y) => rank(x) - rank(y) || (y.lastMessageAt ?? "").localeCompare(x.lastMessageAt ?? "") || x.courseCode.localeCompare(y.courseCode));
  return { rooms, ineligible: elig.reason, schools: elig.institutions.map((i) => i.name), staff: !!(await staffScope(db, user, now)) };
}

// Open chats first, then requests, then read-only chats.
function rank(i: ChatListItemDTO): number {
  if (i.state === "member") return i.phase === "open" ? 0 : 2;
  return 1;
}

/** Total unread across the student's chats, leaving out chats they muted. */
export async function chatUnreadTotal(db: DB, user: User): Promise<number> {
  if (user.isDemo || !user.emailVerifiedAt) return 0;
  const now = new Date();
  const rows = await db
    .select({ member: chatMemberships, room: chatRooms, institution: chatInstitutions })
    .from(chatMemberships)
    .innerJoin(chatRooms, eq(chatRooms.id, chatMemberships.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(and(eq(chatMemberships.userId, user.id), eq(chatMemberships.status, "active"), eq(chatMemberships.notificationsMuted, false), ne(chatRooms.status, "archived")));
  if (!rows.length) return 0;
  if (await activeBan(db, user, now)) return 0;
  const readable = rows.filter((r) => computeAccess({ user, room: r.room, institution: r.institution, member: r.member, requests: [], banned: false, now }).canRead);
  const unread = await unreadByRoom(db, user.id, readable.map((r) => r.room.id));
  return [...unread.values()].reduce((a, b) => a + b, 0);
}

/** Chats at the student's school that are open to requests, matching a search by code or title. */
export async function chatDirectory(db: DB, user: User, query: string): Promise<ChatDirectoryDTO> {
  const now = new Date();
  const elig = await eligibility(db, user, now);
  if (elig.reason === "demo" || elig.reason === "banned" || !elig.institutions.length) return { rooms: [], ineligible: elig.reason ?? "no_school" };
  const q = query.trim().slice(0, 80);
  const compact = q.replace(/[\s_-]+/g, "");
  const where = and(
    inArray(chatRooms.institutionId, elig.institutions.map((i) => i.id)),
    eq(chatRooms.status, "open"),
    sql`${chatRooms.endsOn} >= ${shiftDate(now.toISOString().slice(0, 10), -READ_ONLY_AFTER_DAYS)}::date`,
    q
      ? or(
          sql`replace(${chatRooms.courseCode}, ' ', '') ilike ${`%${likeEscape(compact)}%`}`,
          sql`${chatRooms.courseTitle} ilike ${`%${likeEscape(q)}%`}`,
          sql`${chatRooms.section} ilike ${`%${likeEscape(q)}%`}`,
        )
      : undefined,
  );
  const open = await db
    .select({ room: chatRooms, institution: chatInstitutions })
    .from(chatRooms)
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(where)
    .orderBy(asc(chatRooms.endsOn), asc(chatRooms.courseCode), asc(chatRooms.section))
    .limit(50);
  const known = new Map((await knownRooms(db, user, open.map((r) => r.room.id))).map((k) => [k.room.id, k]));
  const unread = await unreadByRoom(db, user.id, [...known.keys()]);
  return {
    ineligible: elig.reason,
    rooms: open.map((r) => {
      const k = known.get(r.room.id);
      const a = computeAccess({ user, room: r.room, institution: r.institution, member: k?.member ?? null, requests: k?.requests ?? [], banned: false, now });
      return listItem(r.room, r.institution, a, k?.member ?? null, unread.get(r.room.id) ?? 0);
    }),
  };
}

/** Codes a student's course goes by: its code and any alias that is a course code. */
function courseCodes(course: { code: string; aliases: string[] }): string[] {
  const out = new Set<string>([roomCourseCode(course.code)]);
  for (const alias of course.aliases ?? []) {
    const code = roomCourseCode(alias);
    if (/^[A-Z]{2,5} \d{1,3}[A-Z]{0,2}$/.test(code)) out.add(code);
  }
  return [...out];
}

async function ownCourse(db: DB, user: User, courseId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(courseId)) throw new ApiError(404, "Course not found.");
  const [row] = await db
    .select({ course: courses, term: terms })
    .from(courses)
    .leftJoin(terms, eq(terms.id, courses.termId))
    .where(and(eq(courses.id, courseId), eq(courses.userId, user.id)));
  if (!row) throw new ApiError(404, "Course not found.");
  return row;
}

/** Rooms that could be this course's: same school, same code, overlapping term. Matching grants nothing. */
async function courseCandidates(db: DB, user: User, courseId: string) {
  const { course, term } = await ownCourse(db, user, courseId);
  const now = new Date();
  const elig = await eligibility(db, user, now);
  if (!elig.institutions.length) return { course, candidates: [] as Array<{ room: ChatRoom; institution: ChatInstitution }>, elig };
  const rows = await db
    .select({ room: chatRooms, institution: chatInstitutions })
    .from(chatRooms)
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(and(inArray(chatRooms.institutionId, elig.institutions.map((i) => i.id)), inArray(chatRooms.courseCode, courseCodes(course)), ne(chatRooms.status, "archived")));
  const candidates = rows.filter(({ room }) => {
    if (term) {
      const starts = room.startsOn ?? shiftDate(room.endsOn, -150);
      return starts <= term.endDate && room.endsOn >= term.startDate;
    }
    return roomPhase(room, now) === "open";
  });
  return { course, candidates, elig };
}

function shiftDate(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function courseChat(db: DB, user: User, courseId: string): Promise<CourseChatDTO> {
  const { candidates, elig } = await courseCandidates(db, user, courseId);
  if (user.isDemo) return { room: null, others: [], ineligible: "demo" };
  if (!candidates.length) return { room: null, others: [], ineligible: elig.reason };
  const now = new Date();
  const banned = elig.reason === "banned";
  const known = new Map((await knownRooms(db, user, candidates.map((c) => c.room.id))).map((k) => [k.room.id, k]));
  const unread = await unreadByRoom(db, user.id, [...known.keys()]);
  const items = candidates.map(({ room, institution }) => {
    const k = known.get(room.id);
    const a = computeAccess({ user, room, institution, member: k?.member ?? null, requests: k?.requests ?? [], banned, now });
    return listItem(room, institution, a, k?.member ?? null, unread.get(room.id) ?? 0);
  });
  const [link] = await db.select({ roomId: chatCourseLinks.roomId }).from(chatCourseLinks).where(and(eq(chatCourseLinks.userId, user.id), eq(chatCourseLinks.courseId, courseId)));
  const involved = items.find((i) => i.state !== "none" && i.state !== "left");
  const chosen = items.find((i) => i.id === link?.roomId) ?? involved ?? (items.length === 1 ? items[0] : null);
  return { room: chosen ?? null, others: items.filter((i) => i !== chosen), ineligible: elig.reason };
}

export async function getRoom(db: DB, user: User, roomId: string): Promise<ChatRoomDTO> {
  return roomDTO(await visibleRoom(db, user, roomId));
}

export const requestSchema = z.object({
  displayName: z.string().max(100),
  section: z.string().max(100).nullish(),
  acceptRules: z.literal(true, { error: "Accept the chat rules to continue." }),
  rulesVersion: z.string().max(100),
  courseId: z.string().uuid().nullish(),
});

function refuseRequest(a: RoomAccess): never {
  switch (a.state) {
    case "pending":
      throw new ApiError(409, "You already asked to join this chat.", "already_pending");
    case "member":
      throw new ApiError(409, "You’re already in this chat.", "already_member");
    case "verify_email":
      throw new ApiError(403, "Verify your school email first.", "verify_email");
    case "banned":
    case "banned_room":
      throw new ApiError(403, "You can’t join this chat.", "banned");
    case "ineligible":
      throw new ApiError(403, "This chat is for students with a school email from this school.", "ineligible");
    case "left":
      if (a.canRejoin) throw new ApiError(409, "Rejoin this chat instead.", "can_rejoin");
  }
  if (a.phase !== "open") throw new ApiError(403, "This chat isn’t taking requests.", "read_only");
  if (a.declines >= MAX_DECLINES) throw new ApiError(403, "Contact the moderators to ask again.", "decline_limit");
  if (a.reapplyAt && a.reapplyAt > new Date()) throw new ApiError(409, "You can ask again tomorrow.", "cooldown");
  throw new ApiError(403, "You can’t ask to join this chat.", "not_allowed");
}

const SECTION = /^[\p{L}\p{N} ._/-]+$/u;

export async function requestAccess(db: DB, user: User, roomId: string, input: z.infer<typeof requestSchema>): Promise<ChatRoomDTO> {
  if (user.isDemo) throw new ApiError(403, "Class chats aren’t available in the sample workspace.", "demo_restricted");
  if (input.acceptRules !== true || input.rulesVersion !== CHAT_RULES_VERSION) throw new ApiError(409, "The chat rules changed. Review them and try again.", "rules_changed");
  const name = checkDisplayName(input.displayName);
  if (!name.ok) throw new ApiError(400, name.message, "display_name");
  const requested = input.section?.normalize("NFKC").trim().replace(/\s+/g, " ") || null;
  if (requested && (requested.length > LIMITS.sectionMax || !SECTION.test(requested))) throw new ApiError(400, "Enter the section as it appears in your schedule, e.g. A01.", "section");
  await rateLimit(db, `chat-request:${user.id}`, 10, 86_400);
  await roomWrite(db, user, roomId, async (tx, current) => {
    const a = await visibleRoom(tx, current, roomId);
    if (!a.canRequest) refuseRequest(a);
    if (a.room.section && requested && a.room.section !== requested.toUpperCase()) {
      throw new ApiError(400, "Choose the chat for your section.", "section");
    }
    await nameAvailable(tx, roomId, current.id, name.value);
    const section = a.room.section ?? requested;
    const kind = a.state === "reverify" ? "reverify" : "join";
    const schoolEmail = current.email.trim().toLowerCase();
    // All imports, including Canvas, end here. Only a separate human reviewer can admit a student.
    for (let attempt = 0; attempt < 4; attempt++) {
      const [app] = await tx.insert(chatApplications)
        .values({ roomId, userId: current.id, reference: referenceCode(), kind, displayName: name.value, section, schoolEmail, rulesVersion: CHAT_RULES_VERSION, rulesAcceptedAt: new Date() })
        .onConflictDoNothing({ target: chatApplications.reference })
        .returning({ id: chatApplications.id });
      if (app) {
        if (input.courseId) await linkCourse(tx, current, input.courseId, roomId);
        return;
      }
    }
    throw new ApiError(503, "Couldn’t send the request. Try again.");
  });
  return getRoom(db, user, roomId);
}

async function linkCourse(db: DB, user: User, courseId: string, roomId: string) {
  const { candidates } = await courseCandidates(db, user, courseId).catch((error) => {
    if (error instanceof ApiError && error.status === 404) return { candidates: [] as Array<{ room: ChatRoom }> };
    throw error;
  });
  if (!candidates.some((c) => c.room.id === roomId)) return;
  await db
    .insert(chatCourseLinks)
    .values({ userId: user.id, courseId, roomId })
    .onConflictDoUpdate({ target: [chatCourseLinks.userId, chatCourseLinks.courseId], set: { roomId } });
}

export async function cancelRequest(db: DB, user: User, roomId: string): Promise<ChatRoomDTO> {
  await visibleRoom(db, user, roomId);
  await db
    .update(chatApplications)
    .set({ status: "cancelled", decidedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(chatApplications.roomId, roomId), eq(chatApplications.userId, user.id), eq(chatApplications.status, "pending")));
  return getRoom(db, user, roomId);
}

export async function leaveRoom(db: DB, user: User, roomId: string): Promise<ChatRoomDTO> {
  await roomWrite(db, user, roomId, async (tx, current) => {
    const a = await visibleRoom(tx, current, roomId);
    if (!a.member || a.member.status !== "active") throw new ApiError(409, "You’re not in this chat.", "not_member");
    const now = new Date();
    await tx
      .update(chatMemberships)
      .set({ status: "left", role: "member", endedAt: now, endedReason: "left", updatedAt: now })
      .where(and(eq(chatMemberships.id, a.member.id), eq(chatMemberships.status, "active")));
    await tx
      .update(chatApplications)
      .set({ status: "cancelled", decidedAt: now, updatedAt: now })
      .where(and(eq(chatApplications.roomId, roomId), eq(chatApplications.userId, user.id), eq(chatApplications.status, "pending")));
  });
  return getRoom(db, user, roomId);
}

export async function rejoinRoom(db: DB, user: User, roomId: string): Promise<ChatRoomDTO> {
  await roomWrite(db, user, roomId, async (tx, current) => {
    const a = await visibleRoom(tx, current, roomId);
    if (!a.canRejoin || !a.member) throw new ApiError(403, "Ask to join this chat again.", "not_allowed");
    const now = new Date();
    const [joined] = await tx.update(chatMemberships)
      .set({ status: "active", role: "member", endedAt: null, endedReason: null, lastReadSeq: a.room.lastEventSeq, updatedAt: now })
      .where(and(eq(chatMemberships.id, a.member.id), eq(chatMemberships.status, "left"), sql`${chatMemberships.verifiedUntil} > ${now}`))
      .returning({ id: chatMemberships.id });
    if (!joined) throw new ApiError(403, "Ask to join this chat again.", "not_allowed");
  });
  return getRoom(db, user, roomId);
}

export async function setRoomMuted(db: DB, user: User, roomId: string, muted: boolean): Promise<ChatRoomDTO> {
  const a = await roomAccess(db, user, roomId);
  if (!a?.canRead || !a.member) throw new ApiError(403, "You don’t have access to this chat.", "no_access");
  await db.update(chatMemberships).set({ notificationsMuted: muted, updatedAt: new Date() }).where(eq(chatMemberships.id, a.member.id));
  return getRoom(db, user, roomId);
}
