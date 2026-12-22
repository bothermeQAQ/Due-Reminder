/**
 * Who may see and do what in a class chat. Every chat route goes through `roomAccess` (students) or
 * `staffScope` (reviewers): nothing a client sends — a course it added, a school it picked, a link it
 * opened — grants access. Only an approved request does, for the verified school address it was
 * approved for, until the term ends or staff ask for confirmation again.
 */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import {
  chatApplications,
  chatBans,
  chatInstitutions,
  chatMemberships,
  chatRooms,
  staffRoles,
  users,
  type ChatApplication,
  type ChatInstitution,
  type ChatMembership,
  type ChatRoom,
  type User,
} from "../db/schema";
import { ApiError } from "../errors";
import { MAX_DECLINES, READ_ONLY_AFTER_DAYS, REAPPLY_AFTER_HOURS } from "./constants";
import { banFingerprint, emailDomain } from "./names";

const DAY = 86_400_000;
const HOUR = 3_600_000;

export type RoomPhase = "open" | "ended" | "closed" | "archived";

/** A week after the last day of term the room turns read-only. */
export function readOnlyAt(room: Pick<ChatRoom, "endsOn">): Date {
  const [y, m, d] = room.endsOn.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1) + READ_ONLY_AFTER_DAYS * DAY);
}

export function roomPhase(room: Pick<ChatRoom, "status" | "endsOn">, now = new Date()): RoomPhase {
  if (room.status === "archived") return "archived";
  if (room.status === "closed") return "closed";
  return now >= readOnlyAt(room) ? "ended" : "open";
}

/** An approval lasts the term, or less when CHAT_VERIFICATION_DAYS asks for periodic confirmation. */
export function verificationExpiry(room: Pick<ChatRoom, "endsOn">, now = new Date()): Date {
  const end = readOnlyAt(room);
  const days = Number(process.env.CHAT_VERIFICATION_DAYS);
  if (Number.isFinite(days) && days > 0) {
    const cap = new Date(now.getTime() + days * DAY);
    if (cap < end) return cap;
  }
  return end;
}

const lower = (email: string) => email.trim().toLowerCase();

// ── Staff ──

/** CHAT_ADMIN_EMAILS: verified accounts with these addresses administer class chats. */
export function adminEmails(): Set<string> {
  return new Set(
    (process.env.CHAT_ADMIN_EMAILS ?? "")
      .split(",")
      .map((s) => lower(s))
      .filter((s) => s.includes("@")),
  );
}

export async function isPlatformAdmin(db: DB, user: Pick<User, "id" | "email" | "isDemo" | "emailVerifiedAt">): Promise<boolean> {
  if (user.isDemo || !user.emailVerifiedAt) return false;
  if (adminEmails().has(lower(user.email))) return true;
  const [row] = await db
    .select({ role: staffRoles.role })
    .from(staffRoles)
    .where(and(eq(staffRoles.userId, user.id), eq(staffRoles.role, "platform_admin")));
  return !!row;
}

/** A membership's approval still holds: same verified address, and not lapsed (an ended term keeps its readers). */
export function membershipValid(member: ChatMembership, user: Pick<User, "email" | "emailVerifiedAt">, room: Pick<ChatRoom, "status" | "endsOn">, now = new Date()): boolean {
  if (member.status !== "active" || member.verifiedVia !== "manual" || !user.emailVerifiedAt || member.verifiedEmail !== lower(user.email)) return false;
  const phase = roomPhase(room, now);
  if (phase === "archived") return false;
  if (member.verifiedUntil > now) return true;
  return phase !== "open" && member.verifiedUntil >= readOnlyAt(room);
}

export interface StaffScope {
  admin: boolean;
  /** Rooms the user moderates. Every room when admin. */
  roomIds: string[];
}

/** What a reviewer may see. Null for everyone else, so staff pages and routes stay invisible to students. */
export async function staffScope(db: DB, user: User, now = new Date()): Promise<StaffScope | null> {
  if (user.isDemo || !user.emailVerifiedAt) return null;
  if (await activeBan(db, user, now)) return null;
  if (await isPlatformAdmin(db, user)) return { admin: true, roomIds: [] };
  const rows = await db
    .select({ member: chatMemberships, room: chatRooms, institution: chatInstitutions })
    .from(chatMemberships)
    .innerJoin(chatRooms, eq(chatRooms.id, chatMemberships.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(and(eq(chatMemberships.userId, user.id), eq(chatMemberships.role, "moderator"), eq(chatMemberships.status, "active")));
  const roomIds = rows.filter((r) => r.institution.status === "active" && r.institution.emailDomains.includes(emailDomain(user.email)) && membershipValid(r.member, user, r.room, now)).map((r) => r.room.id);
  return roomIds.length ? { admin: false, roomIds } : null;
}

export function inScope(scope: StaffScope, roomId: string): boolean {
  return scope.admin || scope.roomIds.includes(roomId);
}

export async function requireStaff(db: DB, user: User): Promise<StaffScope> {
  const scope = await staffScope(db, user);
  if (!scope) throw new ApiError(404, "Not found.");
  return scope;
}

export async function requireAdmin(db: DB, user: User): Promise<StaffScope> {
  const scope = await staffScope(db, user);
  if (!scope) throw new ApiError(404, "Not found.");
  if (!scope.admin) throw new ApiError(403, "Only administrators can do this.", "admin_only");
  return scope;
}

export function requireRoomInScope(scope: StaffScope, roomId: string) {
  if (!inScope(scope, roomId)) throw new ApiError(404, "Not found.");
}

// ── Students ──

export async function activeBan(db: DB, user: Pick<User, "id" | "email">, now = new Date()) {
  const [ban] = await db
    .select()
    .from(chatBans)
    .where(and(or(eq(chatBans.userId, user.id), eq(chatBans.emailHash, banFingerprint(user.email))), isNull(chatBans.liftedAt), or(isNull(chatBans.expiresAt), gt(chatBans.expiresAt, now))))
    .limit(1);
  return ban ?? null;
}

export type Ineligible = "demo" | "verify_email" | "no_school" | "banned";

export interface Eligibility {
  reason: Ineligible | null;
  /** Active schools whose domain is the account's address. */
  institutions: ChatInstitution[];
}

export async function schoolsFor(db: DB, email: string): Promise<ChatInstitution[]> {
  const domain = emailDomain(email);
  if (!domain) return [];
  return db
    .select()
    .from(chatInstitutions)
    .where(and(eq(chatInstitutions.status, "active"), sql`${chatInstitutions.emailDomains} @> ${JSON.stringify([domain])}::jsonb`));
}

export async function eligibility(db: DB, user: User, now = new Date()): Promise<Eligibility> {
  if (user.isDemo) return { reason: "demo", institutions: [] };
  const institutions = await schoolsFor(db, user.email);
  if (!user.emailVerifiedAt) return { reason: "verify_email", institutions };
  if (await activeBan(db, user, now)) return { reason: "banned", institutions };
  if (!institutions.length) return { reason: "no_school", institutions };
  return { reason: null, institutions };
}

export type AccessState =
  | "member"
  | "pending"
  | "rejected"
  | "none"
  | "left"
  | "removed"
  | "banned_room"
  | "banned"
  | "reverify"
  | "email_changed"
  | "ineligible"
  | "verify_email"
  | "demo"
  | "archived";

export interface AccessInput {
  user: Pick<User, "id" | "email" | "isDemo" | "emailVerifiedAt">;
  room: ChatRoom;
  institution: ChatInstitution;
  member: ChatMembership | null;
  /** The user's requests for this room, newest first. */
  requests: ChatApplication[];
  banned: boolean;
  now: Date;
}

export interface Access {
  phase: RoomPhase;
  state: AccessState;
  /** The address's domain belongs to the room's school. */
  sameSchool: boolean;
  canRead: boolean;
  canPost: boolean;
  canRequest: boolean;
  /** Left while still verified: back in without a new review. */
  canRejoin: boolean;
  /** The student has some history with the room, so can write to its moderators. */
  canContact: boolean;
  isModerator: boolean;
  request: ChatApplication | null;
  pending: ChatApplication | null;
  declines: number;
  reapplyAt: Date | null;
  silencedUntil: Date | null;
}

export function computeAccess({ user, room, institution, member, requests, banned, now }: AccessInput): Access {
  const phase = roomPhase(room, now);
  const email = lower(user.email);
  const sameSchool = institution.status === "active" && institution.emailDomains.includes(emailDomain(email));
  const latest = requests[0] ?? null;
  const pending = requests.find((r) => r.status === "pending") ?? null;
  const declines = requests.filter((r) => r.status === "rejected").length;
  const open = phase === "open";
  const out: Access = {
    phase,
    state: "none",
    sameSchool,
    canRead: false,
    canPost: false,
    canRequest: false,
    canRejoin: false,
    canContact: !!member || requests.length > 0,
    isModerator: false,
    request: latest,
    pending,
    declines,
    reapplyAt: null,
    silencedUntil: null,
  };
  const set = (state: AccessState, patch: Partial<Access> = {}) => Object.assign(out, { state }, patch);
  // A request can be sent when nothing blocks it: open room, same school, verified, nothing pending.
  const cooldown = (from: Date | null | undefined) => (from ? new Date(from.getTime() + REAPPLY_AFTER_HOURS * HOUR) : null);

  const lastDecline = requests.find((r) => r.status === "rejected");
  const retry = cooldown(lastDecline?.decidedAt);
  const mayAsk = open && sameSchool && !!user.emailVerifiedAt && !pending && declines < MAX_DECLINES && (!retry || now >= retry);
  if (user.isDemo) return set("demo", { canContact: false });
  if (phase === "archived") return set("archived", { canContact: false });
  if (banned) return set("banned", { canContact: false });
  if (member?.status === "banned") return set("banned_room", { canContact: false });

  if (!sameSchool) return set("ineligible", { canContact: out.canContact && !!user.emailVerifiedAt });
  if (!pending && !mayAsk && latest?.status === "rejected" && member?.status === "active" && !membershipValid(member, user, room, now)) {
    return set("rejected", { reapplyAt: retry });
  }
  if (member?.status === "active") {
    if (!user.emailVerifiedAt || member.verifiedEmail !== email) return set(pending ? "pending" : "email_changed", { canRequest: mayAsk, reapplyAt: retry });
    if (membershipValid(member, user, room, now)) {
      const silenced = member.silencedUntil && member.silencedUntil > now ? member.silencedUntil : null;
      return set("member", { canRead: true, canPost: open && !silenced, isModerator: member.role === "moderator", silencedUntil: silenced });
    }
    return set(pending ? "pending" : "reverify", { canRequest: mayAsk, reapplyAt: retry });
  }
  if (pending) return set("pending");
  if (!user.emailVerifiedAt) return set("verify_email", { canContact: false });

  if (member?.status === "removed") {
    const at = cooldown(member.endedAt);
    const later = retry;
    const reapplyAt = [at, later].filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? null;
    return set("removed", { reapplyAt, canRequest: mayAsk && declines < MAX_DECLINES && (!reapplyAt || now >= reapplyAt) });
  }
  if (member?.status === "left") {
    const stillVerified = member.verifiedVia === "manual" && member.verifiedEmail === email && member.verifiedUntil > now;
    if (stillVerified) return set("left", { canRejoin: open, canRequest: false });
    return set("left", { canRequest: mayAsk, reapplyAt: retry });
  }
  if (latest?.status === "rejected") {
    const reapplyAt = cooldown(latest.decidedAt);
    return set("rejected", { reapplyAt, canRequest: mayAsk && declines < MAX_DECLINES && (!reapplyAt || now >= reapplyAt) });
  }
  return set("none", { canRequest: mayAsk, reapplyAt: retry });
}

export interface RoomAccess extends Access {
  room: ChatRoom;
  institution: ChatInstitution;
  member: ChatMembership | null;
}

export async function loadRoom(db: DB, roomId: string): Promise<{ room: ChatRoom; institution: ChatInstitution } | null> {
  if (!z.uuid().safeParse(roomId).success) return null;
  const [row] = await db.select({ room: chatRooms, institution: chatInstitutions }).from(chatRooms).innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId)).where(eq(chatRooms.id, roomId));
  return row ?? null;
}

/** Serialize room mutations. Reading the current account under a shared lock also orders sends
 * against account deletion, so no new message can appear after its author has been erased. */
export async function roomWrite<T>(db: DB, user: User, roomId: string, work: (tx: DB, current: User) => Promise<T>): Promise<T> {
  if (!z.uuid().safeParse(roomId).success) throw new ApiError(404, "Chat not found.");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as DB;
    const [current] = await tx.select().from(users).where(eq(users.id, user.id)).for("share");
    if (!current) throw new ApiError(401, "Sign in again.");
    const [room] = await tx.select({ id: chatRooms.id }).from(chatRooms).where(eq(chatRooms.id, roomId)).for("no key update");
    if (!room) throw new ApiError(404, "Chat not found.");
    return work(tx, current);
  });
}

export async function roomAccess(db: DB, user: User, roomId: string, now = new Date()): Promise<RoomAccess | null> {
  const found = await loadRoom(db, roomId);
  if (!found) return null;
  const [member] = await db.select().from(chatMemberships).where(and(eq(chatMemberships.roomId, roomId), eq(chatMemberships.userId, user.id)));
  const requests = await db
    .select()
    .from(chatApplications)
    .where(and(eq(chatApplications.roomId, roomId), eq(chatApplications.userId, user.id)))
    .orderBy(desc(chatApplications.createdAt));
  const banned = !user.isDemo && !!(await activeBan(db, user, now));
  const access = computeAccess({ user, room: found.room, institution: found.institution, member: member ?? null, requests, banned, now });
  return { ...access, ...found, member: member ?? null };
}

/** The room, or a 404 for a room at another school that the student has no history with. */
export async function visibleRoom(db: DB, user: User, roomId: string, now = new Date()): Promise<RoomAccess> {
  const a = await roomAccess(db, user, roomId, now);
  if (!a || (a.state === "ineligible" && !a.canContact) || (a.state === "archived" && !a.member) || a.state === "demo") {
    if (a?.state === "demo") throw new ApiError(403, "Class chats aren’t available in the sample workspace.", "demo_restricted");
    throw new ApiError(404, "This chat isn’t available.", "not_found");
  }
  return a;
}

export async function requireReader(db: DB, user: User, roomId: string, now = new Date()): Promise<RoomAccess & { member: ChatMembership }> {
  const a = await visibleRoom(db, user, roomId, now);
  if (!a.canRead || !a.member) throw new ApiError(403, "You don’t have access to this chat.", "no_access");
  return a as RoomAccess & { member: ChatMembership };
}

export async function requirePoster(db: DB, user: User, roomId: string, now = new Date()): Promise<RoomAccess & { member: ChatMembership }> {
  const a = await requireReader(db, user, roomId, now);
  if (a.phase !== "open") throw new ApiError(403, "This chat is read-only.", "read_only");
  if (a.silencedUntil) throw new ApiError(403, "A moderator paused your messages for now.", "silenced");
  return a;
}
