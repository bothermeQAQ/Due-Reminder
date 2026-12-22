/** Platform administration: schools, rooms, moderators, bans and the activity log. Administrators only. */
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { chatApplications, chatBans, chatInstitutions, chatMemberships, chatModerationActions, chatRooms, users, type ChatRoom, type User } from "../db/schema";
import { ApiError } from "../errors";
import type { StaffActionDTO, StaffBanDTO, StaffInstitutionDTO, StaffRoomDTO } from "@/lib/chat-types";
import { readOnlyAt, requireAdmin, requireStaff, roomPhase, roomWrite } from "./access";
import { datesFitTerm } from "@/lib/chat-policy";
import { LIMITS, TERM_SEASONS, type TermSeason } from "./constants";
import { cleanBody } from "./filter";
import { banFingerprint, offeringKey, roomCourseCode, termLabel } from "./names";
import { notifyChat } from "./notify";
import { moderateMember } from "./review";
import { iso, isUniqueViolation, likeEscape, logAction, roomLabel, roomTermLabel } from "./util";

// Addresses anyone can create: they say nothing about enrollment, so they can't open a school's chats.
const OPEN_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com", "qq.com", "163.com", "126.com", "foxmail.com", "sina.com", "naver.com",
]);
const HOST = /^(?=.{3,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

const domainList = z
  .array(z.string().trim().toLowerCase().max(253))
  .min(1, "Add at least one school email domain.")
  .max(10)
  .transform((list) => [...new Set(list.map((d) => d.replace(/^@/, "")))])
  .refine((list) => list.every((d) => HOST.test(d)), "Use domains like ucsd.edu.")
  .refine((list) => list.every((d) => !OPEN_MAIL.has(d)), "Public email providers can’t be school domains.");

const canvasHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .transform((h) => h.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
  .refine((h) => !h || HOST.test(h), "Use a host like canvas.ucsd.edu.")
  .nullish();

export const institutionSchema = z.object({
  name: z.string().trim().min(2).max(120),
  emailDomains: domainList,
  schoolId: z.number().int().positive().nullish(),
  canvasHost,
  status: z.enum(["active", "archived"]).optional(),
});

export async function listInstitutions(db: DB, user: User): Promise<StaffInstitutionDTO[]> {
  await requireAdmin(db, user);
  const rows = await db
    .select({ i: chatInstitutions, rooms: sql<number>`(select count(*)::int from chat_rooms r where r.institution_id = ${chatInstitutions.id})` })
    .from(chatInstitutions)
    .orderBy(asc(chatInstitutions.name));
  return rows.map(({ i, rooms }) => ({
    id: i.id,
    name: i.name,
    emailDomains: i.emailDomains,
    schoolId: i.schoolId,
    canvasHost: i.canvasHost,
    status: i.status === "archived" ? "archived" : "active",
    rooms: Number(rooms),
    canvasCheck: false,
  }));
}

/** A domain belongs to one school, or students of one could ask for another's chats. */
async function domainsFree(db: DB, domains: string[], exceptId?: string) {
  const others = await db.select({ id: chatInstitutions.id, name: chatInstitutions.name, domains: chatInstitutions.emailDomains }).from(chatInstitutions).where(exceptId ? ne(chatInstitutions.id, exceptId) : undefined);
  for (const o of others) {
    const shared = o.domains.find((d) => domains.includes(d));
    if (shared) throw new ApiError(409, `${shared} already belongs to ${o.name}.`, "domain_taken");
  }
}

export async function createInstitution(db: DB, user: User, raw: z.input<typeof institutionSchema>): Promise<{ id: string }> {
  await requireAdmin(db, user);
  const input = institutionSchema.parse(raw);
  return db.transaction(async (raw) => {
    const db = raw as unknown as DB;
    // Domain sets are JSON arrays. Serialize changes so two schools cannot claim the same domain.
    await db.execute(sql`select pg_advisory_xact_lock(42872, 1)`);
    await domainsFree(db, input.emailDomains);
    try {
      const [row] = await db
        .insert(chatInstitutions)
        .values({ name: input.name, emailDomains: input.emailDomains, schoolId: input.schoolId ?? null, canvasHost: input.canvasHost || null, status: input.status ?? "active" })
        .returning({ id: chatInstitutions.id });
      await logAction(db, { actorId: user.id, action: "school.create", details: { name: input.name, emailDomains: input.emailDomains } });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ApiError(409, "A school with this name already exists.", "name_taken");
      throw e;
    }
  });
}

export async function updateInstitution(db: DB, user: User, id: string, raw: Partial<z.input<typeof institutionSchema>>): Promise<{ ok: true }> {
  await requireAdmin(db, user);
  const input = institutionSchema.partial().parse(raw);
  return db.transaction(async (raw) => {
    const db = raw as unknown as DB;
    // Domain sets are JSON arrays. Serialize changes so two schools cannot claim the same domain.
    await db.execute(sql`select pg_advisory_xact_lock(42872, 1)`);
    const [current] = await db.select().from(chatInstitutions).where(eq(chatInstitutions.id, id));
    if (!current) throw new ApiError(404, "School not found.");
    if (input.emailDomains) await domainsFree(db, input.emailDomains, id);
    try {
      await db
        .update(chatInstitutions)
        .set({
          ...(input.name ? { name: input.name } : {}),
          ...(input.emailDomains ? { emailDomains: input.emailDomains } : {}),
          ...(input.schoolId !== undefined ? { schoolId: input.schoolId ?? null } : {}),
          ...(input.canvasHost !== undefined ? { canvasHost: input.canvasHost || null } : {}),
          ...(input.status ? { status: input.status } : {}),
          updatedAt: new Date(),
        })
        .where(eq(chatInstitutions.id, id));
    } catch (e) {
      if (isUniqueViolation(e)) throw new ApiError(409, "A school with this name already exists.", "name_taken");
      throw e;
    }
    await logAction(db, { actorId: user.id, action: "school.update", details: { id, ...input } });
    return { ok: true } as const;
  });
}

// ── Rooms ──

const day = z.iso.date();
const canvasIds = z
  .array(z.string().trim().regex(/^\d{1,20}$/, "Canvas course ids are numbers."))
  .max(20)
  .transform((ids) => [...new Set(ids)]);

export const roomCreateSchema = z.object({
  institutionId: z.string().uuid(),
  courseCode: z.string().trim().min(2).max(40),
  courseTitle: z.string().trim().max(160).nullish(),
  section: z.string().max(100).transform((s) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase())
    .pipe(z.string().max(LIMITS.sectionMax).regex(/^[\p{L}\p{N} ._/-]*$/u, "Enter a section, e.g. A01.")).nullish(),
  termSeason: z.enum(TERM_SEASONS),
  termYear: z.number().int().min(2020).max(2100),
  termLabel: z.string().trim().max(60).nullish(),
  startsOn: day.nullish(),
  endsOn: day,
  canvasCourseIds: canvasIds.optional(),
  verificationNote: z.string().max(LIMITS.verificationNoteMax).nullish(),
});

export const roomUpdateSchema = z.object({
  courseTitle: z.string().trim().max(160).nullish(),
  termLabel: z.string().trim().min(2).max(60).optional(),
  startsOn: day.nullish(),
  endsOn: day.optional(),
  canvasCourseIds: canvasIds.optional(),
  status: z.enum(["open", "closed", "archived"]).optional(),
  verificationNote: z.string().max(LIMITS.verificationNoteMax).nullish(),
  pinnedNotice: z.string().max(LIMITS.pinnedMax).nullish(),
});

function staffRoomDTO(room: ChatRoom, school: string, counts: { members: number; moderators: number; pending: number }): StaffRoomDTO {
  return {
    id: room.id,
    institutionId: room.institutionId,
    school,
    courseCode: room.courseCode,
    courseTitle: room.courseTitle,
    termSeason: room.termSeason,
    termYear: room.termYear,
    termLabel: roomTermLabel(room),
    baseTermLabel: room.termLabel,
    section: room.section,
    startsOn: room.startsOn,
    endsOn: room.endsOn,
    canvasCourseIds: room.canvasCourseIds,
    status: room.status as StaffRoomDTO["status"],
    phase: roomPhase(room),
    verificationNote: room.verificationNote,
    pinnedNotice: room.pinnedNotice,
    lastMessageAt: iso(room.lastMessageAt),
    createdAt: room.createdAt.toISOString(),
    ...counts,
  };
}

const memberCount = sql<number>`(select count(*)::int from chat_memberships m where m.room_id = ${chatRooms.id} and m.status = 'active')`;
const moderatorCount = sql<number>`(select count(*)::int from chat_memberships m where m.room_id = ${chatRooms.id} and m.status = 'active' and m.role = 'moderator')`;
const pendingCount = sql<number>`(select count(*)::int from chat_applications a where a.room_id = ${chatRooms.id} and a.status = 'pending')`;

export async function listRooms(db: DB, user: User, opts: { q?: string; status?: string; institutionId?: string; ids?: string[] } = {}): Promise<StaffRoomDTO[]> {
  // Moderators see the rooms they moderate; administrators see all.
  const scope = await requireStaff(db, user);
  const q = opts.q?.trim();
  const rows = await db
    .select({ room: chatRooms, school: chatInstitutions.name, members: memberCount, moderators: moderatorCount, pending: pendingCount })
    .from(chatRooms)
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(
      and(
        scope.admin ? undefined : inArray(chatRooms.id, scope.roomIds),
        opts.status && ["open", "closed", "archived"].includes(opts.status) ? eq(chatRooms.status, opts.status) : opts.status === "all" ? undefined : ne(chatRooms.status, "archived"),
        opts.institutionId ? eq(chatRooms.institutionId, opts.institutionId) : undefined,
        opts.ids ? inArray(chatRooms.id, opts.ids) : undefined,
        q ? or(sql`replace(${chatRooms.courseCode}, ' ', '') ilike ${`%${likeEscape(q.replace(/\s+/g, ""))}%`}`, ilike(chatRooms.courseTitle, `%${likeEscape(q)}%`)) : undefined,
      ),
    )
    .orderBy(desc(chatRooms.termYear), asc(chatRooms.courseCode))
    .limit(500);
  return rows.map((r) => staffRoomDTO(r.room, r.school, { members: Number(r.members), moderators: Number(r.moderators), pending: Number(r.pending) }));
}

export async function getStaffRoom(db: DB, user: User, roomId: string): Promise<StaffRoomDTO> {
  if (!/^[0-9a-f-]{36}$/i.test(roomId)) throw new ApiError(404, "Chat not found.");
  const [room] = await listRooms(db, user, { ids: [roomId], status: "all" });
  if (!room) throw new ApiError(404, "Chat not found.");
  return room;
}

function checkTermDates(season: string, year: number, startsOn: string | null, endsOn: string) {
  if (!datesFitTerm(season, year, startsOn, endsOn)) throw new ApiError(400, `These dates don’t fit ${termLabel(season as TermSeason, year)}.`, "term_dates");
}

export async function createRoom(db: DB, user: User, raw: z.input<typeof roomCreateSchema>): Promise<{ id: string }> {
  await requireAdmin(db, user);
  const input = roomCreateSchema.parse(raw);
  const [institution] = await db.select().from(chatInstitutions).where(eq(chatInstitutions.id, input.institutionId));
  if (!institution) throw new ApiError(404, "School not found.");
  if (institution.status !== "active") throw new ApiError(409, "This school is archived.");
  const code = roomCourseCode(input.courseCode);
  if (input.startsOn && input.startsOn > input.endsOn) throw new ApiError(400, "The term must start before it ends.");
  const season = input.termSeason as TermSeason;
  checkTermDates(season, input.termYear, input.startsOn || null, input.endsOn);
  try {
    const [row] = await db
      .insert(chatRooms)
      .values({
        institutionId: institution.id,
        offeringKey: offeringKey(institution.id, input.termYear, season, code, input.section),
        section: input.section || null,
        courseCode: code,
        courseTitle: input.courseTitle || null,
        termSeason: season,
        termYear: input.termYear,
        termLabel: input.termLabel || termLabel(season, input.termYear),
        startsOn: input.startsOn || null,
        endsOn: input.endsOn,
        canvasCourseIds: input.canvasCourseIds ?? [],
        verificationNote: input.verificationNote ? cleanBody(input.verificationNote) : null,
        createdBy: user.id,
      })
      .returning({ id: chatRooms.id });
    await logAction(db, { actorId: user.id, action: "room.create", roomId: row.id, details: { courseCode: code, term: `${input.termYear}-${season}`, section: input.section || null, school: institution.name } });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError(409, "A chat for this course, term and section already exists.", "room_exists");
    throw e;
  }
}

export async function updateRoom(db: DB, user: User, roomId: string, raw: z.input<typeof roomUpdateSchema>): Promise<{ ok: true }> {
  await requireAdmin(db, user);
  const input = roomUpdateSchema.parse(raw);
  const [room] = await db.select().from(chatRooms).where(eq(chatRooms.id, roomId));
  if (!room) throw new ApiError(404, "Chat not found.");
  const startsOn = input.startsOn !== undefined ? input.startsOn || null : room.startsOn;
  const endsOn = input.endsOn ?? room.endsOn;
  if (startsOn && startsOn > endsOn) throw new ApiError(400, "The term must start before it ends.");
  // Only when the dates change: an older chat can still be renamed or closed.
  if (startsOn !== room.startsOn || endsOn !== room.endsOn) checkTermDates(room.termSeason, room.termYear, startsOn, endsOn);
  const now = new Date();
  const patch: Partial<ChatRoom> = { updatedAt: now };
  if (input.courseTitle !== undefined) patch.courseTitle = input.courseTitle || null;
  if (input.termLabel) patch.termLabel = input.termLabel;
  if (input.startsOn !== undefined) patch.startsOn = startsOn;
  if (input.endsOn) patch.endsOn = endsOn;
  if (input.canvasCourseIds) patch.canvasCourseIds = input.canvasCourseIds;
  if (input.status) patch.status = input.status;
  if (input.verificationNote !== undefined) patch.verificationNote = input.verificationNote ? cleanBody(input.verificationNote) : null;
  if (input.pinnedNotice !== undefined) {
    patch.pinnedNotice = input.pinnedNotice ? cleanBody(input.pinnedNotice) : null;
    patch.pinnedAt = patch.pinnedNotice ? now : null;
  }
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    await tx.update(chatRooms).set(patch).where(eq(chatRooms.id, roomId));
    // A longer term extends approvals that ran to the old end; a shorter one doesn't cut them short.
    if (input.endsOn && input.endsOn > room.endsOn) {
      await tx
        .update(chatMemberships)
        .set({ verifiedUntil: readOnlyAt({ endsOn }), updatedAt: now })
        .where(and(eq(chatMemberships.roomId, roomId), eq(chatMemberships.verifiedUntil, readOnlyAt(room))));
    }
    if (input.status && input.status !== "open") {
      await tx.update(chatApplications).set({ status: "expired", decidedAt: now, updatedAt: now }).where(and(eq(chatApplications.roomId, roomId), eq(chatApplications.status, "pending")));
    }
  });
  await logAction(db, { actorId: user.id, action: input.status && input.status !== room.status ? `room.${input.status}` : "room.update", roomId, details: input });
  return { ok: true };
}

/** Ask every member to confirm enrollment again: access pauses until a reviewer approves their new request. */
export async function requestReverification(db: DB, user: User, roomId: string): Promise<{ members: number }> {
  return roomWrite(db, user, roomId, async (db, user) => {
    await requireAdmin(db, user);
    const [room] = await db.select().from(chatRooms).where(eq(chatRooms.id, roomId));
    if (!room) throw new ApiError(404, "Chat not found.");
    if (roomPhase(room) !== "open") throw new ApiError(409, "Only open chats can ask for confirmation.");
    const now = new Date();
    const rows = await db
      .update(chatMemberships)
      .set({ verifiedUntil: now, updatedAt: now })
      .where(and(eq(chatMemberships.roomId, roomId), inArray(chatMemberships.status, ["active", "left"])))
      .returning({ id: chatMemberships.id, userId: chatMemberships.userId, status: chatMemberships.status });
    const active = rows.filter((r) => r.status === "active");
    for (const r of active) await notifyChat(db, r.userId, { title: "Confirm your enrollment", body: roomLabel(room), roomId, dedupeKey: `chat-reverify:${r.id}:${now.getTime()}` });
    await logAction(db, { actorId: user.id, action: "room.reverify", roomId, details: { members: active.length } });
    return { members: active.length };
  });
}

export const moderatorSchema = z.object({ email: z.string().trim().toLowerCase().email().max(200), displayName: z.string().max(100).nullish() });

/** Kept for older staff clients. Role changes never create or reactivate a membership. */
export async function addModerator(db: DB, user: User, roomId: string, raw: z.input<typeof moderatorSchema>): Promise<{ ok: true }> {
  await requireAdmin(db, user);
  const input = moderatorSchema.parse(raw);
  const [row] = await db.select({ id: chatMemberships.id }).from(chatMemberships)
    .innerJoin(users, eq(users.id, chatMemberships.userId))
    .where(and(eq(chatMemberships.roomId, roomId), sql`lower(${users.email}) = ${input.email}`));
  if (!row) throw new ApiError(409, "Only approved members can moderate.", "not_member");
  return moderateMember(db, user, roomId, row.id, { type: "role", role: "moderator" });
}

// ── Bans ──

export const banSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  reason: z.string().trim().min(3).max(LIMITS.reasonNoteMax),
  days: z.number().int().min(1).max(3650).nullish(),
});

export async function listBans(db: DB, user: User): Promise<StaffBanDTO[]> {
  await requireAdmin(db, user);
  const now = new Date();
  const rows = await db
    .select({ b: chatBans, email: users.email })
    .from(chatBans)
    .leftJoin(users, eq(users.id, chatBans.userId))
    .orderBy(desc(chatBans.createdAt))
    .limit(500);
  return rows.map(({ b, email }) => ({
    id: b.id,
    email,
    reason: b.reason,
    expiresAt: iso(b.expiresAt),
    liftedAt: iso(b.liftedAt),
    createdAt: b.createdAt.toISOString(),
    active: !b.liftedAt && (!b.expiresAt || b.expiresAt > now),
  }));
}

/** Remove someone from every class chat. Works before they sign up, and survives account deletion. */
export async function createBan(db: DB, user: User, raw: z.input<typeof banSchema>): Promise<{ id: string }> {
  await requireAdmin(db, user);
  const input = banSchema.parse(raw);
  const [target] = await db.select().from(users).where(sql`lower(${users.email}) = ${input.email}`);
  if (target?.id === user.id || banFingerprint(user.email) === banFingerprint(input.email)) throw new ApiError(400, "You can’t ban yourself.");
  const now = new Date();
  const [row] = await db
    .insert(chatBans)
    .values({ userId: target?.id ?? null, emailHash: banFingerprint(input.email), reason: input.reason, expiresAt: input.days ? new Date(now.getTime() + input.days * 86_400_000) : null, createdBy: user.id })
    .returning({ id: chatBans.id });
  if (target) {
    await db.update(chatApplications).set({ status: "cancelled", decidedAt: now, decidedBy: user.id, updatedAt: now }).where(and(eq(chatApplications.userId, target.id), eq(chatApplications.status, "pending")));
  }
  await logAction(db, { actorId: user.id, action: "ban.create", targetUserId: target?.id ?? null, details: { reason: input.reason, days: input.days ?? null } });
  return row;
}

export async function liftBan(db: DB, user: User, banId: string): Promise<{ ok: true }> {
  await requireAdmin(db, user);
  if (!/^[0-9a-f-]{36}$/i.test(banId)) throw new ApiError(404, "Ban not found.");
  const [row] = await db.update(chatBans).set({ liftedAt: new Date(), liftedBy: user.id }).where(and(eq(chatBans.id, banId), isNull(chatBans.liftedAt))).returning({ userId: chatBans.userId });
  if (row) await logAction(db, { actorId: user.id, action: "ban.lift", targetUserId: row.userId });
  return { ok: true };
}

// ── Activity ──

const LABELS: Record<string, string> = {
  "request.approve": "Approved request",
  "request.approve_canvas": "Approved by Canvas check",
  "request.decline": "Declined request",
  "message.remove": "Removed message",
  "message.release": "Released held message",
  "report.actioned": "Resolved report",
  "report.dismissed": "Dismissed report",
  "member.silence": "Paused messages",
  "member.unsilence": "Resumed messages",
  "member.remove": "Removed member",
  "member.ban": "Banned from chat",
  "member.unban": "Lifted chat ban",
  "member.rename": "Renamed member",
  "member.role": "Changed role",
  "room.create": "Created chat",
  "room.update": "Edited chat",
  "room.open": "Reopened chat",
  "room.closed": "Made chat read-only",
  "room.archived": "Archived chat",
  "room.notes": "Edited notice",
  "room.reverify": "Asked members to confirm enrollment",
  "school.create": "Added school",
  "school.update": "Edited school",
  "ban.create": "Banned from class chats",
  "ban.lift": "Lifted ban",
  "admin.grant": "Made administrator",
  "admin.revoke": "Removed administrator",
};

export async function actionLog(db: DB, user: User, opts: { roomId?: string } = {}): Promise<StaffActionDTO[]> {
  await requireAdmin(db, user);
  const actor = sql<string | null>`(select email from users u where u.id = ${chatModerationActions.actorId})`;
  const target = sql<string | null>`coalesce(${chatModerationActions.details}->>'member', (select email from users u where u.id = ${chatModerationActions.targetUserId}))`;
  const rows = await db
    .select({ a: chatModerationActions, actor, target, room: chatRooms })
    .from(chatModerationActions)
    .leftJoin(chatRooms, eq(chatRooms.id, chatModerationActions.roomId))
    .where(opts.roomId ? eq(chatModerationActions.roomId, opts.roomId) : undefined)
    .orderBy(desc(chatModerationActions.createdAt))
    .limit(300);
  return rows.map(({ a, actor: by, target: who, room }) => {
    const d = a.details as Record<string, unknown>;
    const detail = [d.reason, d.note, d.reference, d.hours ? `${d.hours} h` : null, d.role, d.to ? `→ ${d.to}` : null].filter((x) => typeof x === "string" || typeof x === "number").join(" · ");
    return { id: a.id, action: LABELS[a.action] ?? a.action, actor: by ?? (a.actorId ? null : "Automatic"), room: room ? roomLabel(room) : null, target: who, detail: detail || null, createdAt: a.createdAt.toISOString() };
  });
}
