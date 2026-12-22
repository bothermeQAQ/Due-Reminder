/**
 * Reviewing: requests, reports, held messages and members. Platform administrators see every room;
 * a course moderator sees the rooms they moderate. Students see none of this (`requireStaff` 404s).
 */
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { chatApplications, chatInstitutions, chatMemberships, chatMessages, chatReports, chatRooms, users, type ChatRoom, type User } from "../db/schema";
import { ApiError } from "../errors";
import type { StaffHeldDTO, StaffMemberDTO, StaffOverviewDTO, StaffReportDTO, StaffRequestDTO } from "@/lib/chat-types";
import { activeBan, requireRoomInScope, requireStaff, requireReader, roomPhase, roomWrite, verificationExpiry, type StaffScope } from "./access";
import { emailDomain } from "./names";
import { CHAT_RULES_VERSION, DECLINE_REASONS, HOLD_REASONS, LIMITS, REPORT_REASONS, type DeclineReason } from "./constants";
import { checkDisplayName, cleanBody } from "./filter";
import { changeMessage } from "./messages";
import { notifyChat } from "./notify";
import { iso, isUniqueViolation, logAction, roomLabel, roomRef } from "./util";

const scoped = (scope: StaffScope, col: typeof chatRooms.id | typeof chatApplications.roomId | typeof chatReports.roomId | typeof chatMessages.roomId) =>
  scope.admin ? undefined : inArray(col, scope.roomIds.length ? scope.roomIds : ["00000000-0000-0000-0000-000000000000"]);

/** A name is taken when another student uses it in the room, or is asking to. */
export async function nameAvailable(db: DB, roomId: string, userId: string, name: string) {
  const lowered = name.toLowerCase();
  const [member] = await db
    .select({ id: chatMemberships.id })
    .from(chatMemberships)
    .where(and(eq(chatMemberships.roomId, roomId), ne(chatMemberships.userId, userId), sql`lower(${chatMemberships.displayName}) = ${lowered}`));
  const [asking] = await db
    .select({ id: chatApplications.id })
    .from(chatApplications)
    .where(and(eq(chatApplications.roomId, roomId), ne(chatApplications.userId, userId), eq(chatApplications.status, "pending"), sql`lower(${chatApplications.displayName}) = ${lowered}`));
  if (member || asking) throw new ApiError(409, "This name is taken in this chat.", "name_taken");
}

// ── Overview ──

export async function staffOverview(db: DB, user: User): Promise<StaffOverviewDTO> {
  const scope = await requireStaff(db, user);
  return { admin: scope.admin, counts: await staffCounts(db, scope, user.id), rooms: await scopeRooms(db, scope) };
}

export async function staffCounts(db: DB, scope: StaffScope, userId: string) {
  const [{ requests }] = await db
    .select({ requests: sql<number>`count(*)::int` })
    .from(chatApplications)
    .where(and(eq(chatApplications.status, "pending"), scoped(scope, chatApplications.roomId)));
  const [{ reports }] = await db
    .select({ reports: sql<number>`count(*)::int` })
    .from(chatReports)
    .where(and(eq(chatReports.status, "open"), sql`${chatReports.subjectUserId} is distinct from ${userId}::uuid`, scoped(scope, chatReports.roomId)));
  const [{ held }] = await db
    .select({ held: sql<number>`count(*)::int` })
    .from(chatMessages)
    .where(and(eq(chatMessages.state, "held"), scoped(scope, chatMessages.roomId)));
  return { requests: Number(requests), reports: Number(reports), held: Number(held) };
}

async function scopeRooms(db: DB, scope: StaffScope) {
  const rows = await db
    .select({ room: chatRooms, institution: chatInstitutions })
    .from(chatRooms)
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .where(and(ne(chatRooms.status, "archived"), scoped(scope, chatRooms.id)))
    .orderBy(asc(chatRooms.courseCode))
    .limit(500);
  return rows.map((r) => roomRef(r.room, r.institution));
}

// ── Requests ──

export async function listRequests(db: DB, user: User, opts: { status?: string; roomId?: string } = {}): Promise<StaffRequestDTO[]> {
  const scope = await requireStaff(db, user);
  const status = ["pending", "approved", "rejected", "cancelled", "expired"].includes(opts.status ?? "") ? opts.status! : "pending";
  const decider = sql<string | null>`(select email from users d where d.id = ${chatApplications.decidedBy})`;
  const rows = await db
    .select({ app: chatApplications, room: chatRooms, institution: chatInstitutions, currentEmail: users.email, decider })
    .from(chatApplications)
    .innerJoin(chatRooms, eq(chatRooms.id, chatApplications.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .innerJoin(users, eq(users.id, chatApplications.userId))
    .where(and(eq(chatApplications.status, status), scoped(scope, chatApplications.roomId), opts.roomId ? eq(chatApplications.roomId, opts.roomId) : undefined))
    .orderBy(status === "pending" ? asc(chatApplications.createdAt) : desc(chatApplications.decidedAt))
    .limit(200);
  if (!rows.length) return [];
  const pairs = rows.map((r) => sql`(${r.app.roomId}::uuid, ${r.app.userId}::uuid)`);
  const history = await db
    .select({ roomId: chatApplications.roomId, userId: chatApplications.userId, requests: sql<number>`count(*)::int`, declines: sql<number>`count(*) filter (where ${chatApplications.status} = 'rejected')::int` })
    .from(chatApplications)
    .where(sql`(${chatApplications.roomId}, ${chatApplications.userId}) in (${sql.join(pairs, sql`, `)})`)
    .groupBy(chatApplications.roomId, chatApplications.userId);
  const members = await db
    .select({ roomId: chatMemberships.roomId, userId: chatMemberships.userId, status: chatMemberships.status })
    .from(chatMemberships)
    .where(sql`(${chatMemberships.roomId}, ${chatMemberships.userId}) in (${sql.join(pairs, sql`, `)})`);
  const key = (roomId: string, userId: string) => `${roomId}|${userId}`;
  const hist = new Map(history.map((h) => [key(h.roomId, h.userId), h]));
  const mem = new Map(members.map((m) => [key(m.roomId, m.userId), m.status]));
  return rows.map(({ app, room, institution, currentEmail, decider: decidedBy }) => {
    const h = hist.get(key(app.roomId, app.userId));
    const m = mem.get(key(app.roomId, app.userId));
    const check = app.autoCheck as { ok?: boolean; detail?: string } | null;
    return {
      id: app.id,
      reference: app.reference,
      kind: app.kind === "reverify" ? "reverify" : "join",
      status: app.status as StaffRequestDTO["status"],
      displayName: app.displayName,
      section: app.section,
      schoolEmail: app.schoolEmail,
      emailChanged: currentEmail.trim().toLowerCase() !== app.schoolEmail,
      canReview: app.userId !== user.id,
      createdAt: app.createdAt.toISOString(),
      decidedAt: iso(app.decidedAt),
      decidedBy: scope.admin ? decidedBy : null,
      reason: app.rejectionReason ? DECLINE_REASONS[app.rejectionReason as DeclineReason] ?? null : null,
      note: app.rejectionNote,
      room: roomRef(room, institution),
      history: { requests: Number(h?.requests ?? 1), declines: Number(h?.declines ?? 0), removed: m === "removed", left: m === "left", bannedFromRoom: m === "banned" },
      autoCheck: check && typeof check.ok === "boolean" ? { ok: check.ok, detail: String(check.detail ?? "") } : null,
    };
  });
}

/** Called only after locking the room and the pending request, in the reviewer's transaction. */
async function approveRequest(tx: DB, actor: User, app: typeof chatApplications.$inferSelect, room: ChatRoom) {
  const now = new Date();
  if (roomPhase(room, now) !== "open") throw new ApiError(409, "This chat isn’t taking new members.", "read_only");
  const [applicant] = await tx.select().from(users).where(eq(users.id, app.userId)).for("share");
  if (!applicant?.emailVerifiedAt || applicant.isDemo || applicant.email.trim().toLowerCase() !== app.schoolEmail) {
    throw new ApiError(409, "The student’s school email changed since they asked. Decline this request.", "email_changed");
  }
  const [school] = await tx.select().from(chatInstitutions).where(eq(chatInstitutions.id, room.institutionId)).for("share");
  if (school?.status !== "active" || !school.emailDomains.includes(emailDomain(app.schoolEmail))) {
    throw new ApiError(409, "This school email is no longer eligible.", "ineligible");
  }
  if (app.rulesVersion !== CHAT_RULES_VERSION || (room.section && app.section !== room.section)) {
    throw new ApiError(409, "Ask the student to apply again.", "outdated_request");
  }
  if (await activeBan(tx, applicant, now)) throw new ApiError(409, "This student is banned from class chats.", "banned");
  const [existing] = await tx.select().from(chatMemberships).where(and(eq(chatMemberships.roomId, app.roomId), eq(chatMemberships.userId, app.userId))).for("update");
  if (existing?.status === "banned") throw new ApiError(409, "This student is banned from this chat.", "banned");
  const values = {
    displayName: app.displayName,
    verifiedVia: "manual",
    verifiedBy: actor.id,
    verifiedAt: now,
    verifiedUntil: verificationExpiry(room, now),
    verifiedEmail: app.schoolEmail,
    updatedAt: now,
  };
  try {
    if (existing) {
      const returning = existing.status !== "active";
      await tx
        .update(chatMemberships)
        .set({ ...values, status: "active", endedAt: null, endedReason: null, ...(existing.verifiedVia !== "manual" || existing.verifiedEmail !== app.schoolEmail ? { role: "member" } : {}), ...(returning ? { lastReadSeq: room.lastEventSeq, silencedUntil: null, joinedAt: now } : {}) })
        .where(eq(chatMemberships.id, existing.id));
    } else {
      await tx.insert(chatMemberships).values({ ...values, roomId: app.roomId, userId: app.userId, role: "member", status: "active", lastReadSeq: room.lastEventSeq, joinedAt: now });
    }
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError(409, "Another member uses this display name. Decline with “Choose a different display name”.", "name_taken");
    throw e;
  }
  await tx.update(chatApplications).set({ status: "approved", decidedBy: actor.id, decidedAt: now, updatedAt: now }).where(eq(chatApplications.id, app.id));
  await logAction(tx, { actorId: actor.id, action: "request.approve", roomId: room.id, targetUserId: app.userId, applicationId: app.id, details: { reference: app.reference } });
  await notifyChat(tx, app.userId, { title: app.kind === "reverify" ? "Enrollment confirmed" : "Class chat request approved", body: roomLabel(room), roomId: room.id, dedupeKey: `chat-approved:${app.id}` });
}

export const decisionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({
    action: z.literal("reject"),
    reason: z.enum(Object.keys(DECLINE_REASONS) as [DeclineReason, ...DeclineReason[]]),
    note: z.string().trim().max(LIMITS.reasonNoteMax).nullish(),
  }),
]);

export async function decideRequest(db: DB, user: User, appId: string, input: z.infer<typeof decisionSchema>): Promise<{ ok: true }> {
  if (!z.uuid().safeParse(appId).success) throw new ApiError(404, "Request not found.");
  const [ref] = await db.select({ roomId: chatApplications.roomId }).from(chatApplications).where(eq(chatApplications.id, appId));
  if (!ref) throw new ApiError(404, "Request not found.");
  return roomWrite(db, user, ref.roomId, async (tx, actor) => {
    requireRoomInScope(await requireStaff(tx, actor), ref.roomId);
    const [app] = await tx.select().from(chatApplications).where(eq(chatApplications.id, appId)).for("update");
    if (!app) throw new ApiError(404, "Request not found.");
    if (app.userId === actor.id) throw new ApiError(403, "Someone else has to review your request.", "own_request");
    if (app.status !== "pending") throw new ApiError(409, "This request was already handled.", "already_decided");
    const [room] = await tx.select().from(chatRooms).where(eq(chatRooms.id, ref.roomId));
    if (input.action === "approve") {
      await approveRequest(tx, actor, app, room);
      return { ok: true } as const;
    }
    const now = new Date();
    const decided = await tx
      .update(chatApplications)
      .set({ status: "rejected", rejectionReason: input.reason, rejectionNote: input.note || null, decidedBy: user.id, decidedAt: now, updatedAt: now })
      .where(and(eq(chatApplications.id, appId), eq(chatApplications.status, "pending")))
      .returning({ id: chatApplications.id });
    if (!decided.length) throw new ApiError(409, "This request was already handled.", "already_decided");
    await logAction(tx, { actorId: user.id, action: "request.decline", roomId: app.roomId, targetUserId: app.userId, applicationId: app.id, details: { reference: app.reference, reason: input.reason, note: input.note || null } });
    await notifyChat(tx, app.userId, { title: "Class chat request declined", body: roomLabel(room), roomId: room.id, dedupeKey: `chat-declined:${app.id}` });
    return { ok: true } as const;
  });
}

// ── Reports ──

export async function listReports(db: DB, user: User, opts: { status?: string; roomId?: string } = {}): Promise<StaffReportDTO[]> {
  const scope = await requireStaff(db, user);
  const status = ["open", "actioned", "dismissed", "closed"].includes(opts.status ?? "") ? opts.status! : "open";
  const byStatus = status === "closed" ? inArray(chatReports.status, ["actioned", "dismissed"]) : eq(chatReports.status, status);
  const rows = await db
    .select({ r: chatReports, room: chatRooms, institution: chatInstitutions, msg: chatMessages })
    .from(chatReports)
    .innerJoin(chatRooms, eq(chatRooms.id, chatReports.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .leftJoin(chatMessages, eq(chatMessages.id, chatReports.messageId))
    .where(and(byStatus, scoped(scope, chatReports.roomId), sql`${chatReports.subjectUserId} is distinct from ${user.id}::uuid`, opts.roomId ? eq(chatReports.roomId, opts.roomId) : undefined))
    .orderBy(status === "open" ? asc(chatReports.createdAt) : desc(chatReports.resolvedAt))
    .limit(200);
  if (!rows.length) return [];
  const people = new Map<string, { id: string; name: string; status: string; role: string }>();
  const wanted = rows.flatMap(({ r }) => [r.subjectUserId, r.reporterId].filter((id): id is string => !!id).map((id) => sql`(${r.roomId}::uuid, ${id}::uuid)`));
  if (wanted.length) {
    const found = await db
      .select({ id: chatMemberships.id, roomId: chatMemberships.roomId, userId: chatMemberships.userId, name: chatMemberships.displayName, status: chatMemberships.status, role: chatMemberships.role })
      .from(chatMemberships)
      .where(sql`(${chatMemberships.roomId}, ${chatMemberships.userId}) in (${sql.join(wanted, sql`, `)})`);
    for (const f of found) people.set(`${f.roomId}|${f.userId}`, f);
  }
  // Someone writing to moderators may not be a member: their latest request names them.
  const asked = new Map<string, { name: string; reference: string }>();
  const contacts = rows.filter(({ r }) => r.kind === "contact" && r.reporterId).map(({ r }) => sql`(${r.roomId}::uuid, ${r.reporterId}::uuid)`);
  if (contacts.length) {
    const found = await db
      .select({ roomId: chatApplications.roomId, userId: chatApplications.userId, name: chatApplications.displayName, reference: chatApplications.reference })
      .from(chatApplications)
      .where(sql`(${chatApplications.roomId}, ${chatApplications.userId}) in (${sql.join(contacts, sql`, `)})`)
      .orderBy(desc(chatApplications.createdAt));
    for (const f of found) if (!asked.has(`${f.roomId}|${f.userId}`)) asked.set(`${f.roomId}|${f.userId}`, { name: f.name, reference: f.reference });
  }
  const messageIds = [...new Set(rows.map(({ r }) => r.messageId).filter((id): id is string => !!id))];
  const counts = new Map<string, number>();
  if (messageIds.length) {
    const c = await db
      .select({ messageId: chatReports.messageId, n: sql<number>`count(*)::int` })
      .from(chatReports)
      .where(and(inArray(chatReports.messageId, messageIds), eq(chatReports.status, "open")))
      .groupBy(chatReports.messageId);
    for (const x of c) if (x.messageId) counts.set(x.messageId, Number(x.n));
  }
  return rows.map(({ r, room, institution, msg }) => {
    const subject = r.subjectUserId ? people.get(`${r.roomId}|${r.subjectUserId}`) : undefined;
    const reporter = r.reporterId ? people.get(`${r.roomId}|${r.reporterId}`) : undefined;
    const request = r.kind === "contact" && r.reporterId ? asked.get(`${r.roomId}|${r.reporterId}`) : undefined;
    return {
      id: r.id,
      canReview: r.reporterId !== user.id && r.subjectUserId !== user.id,
      kind: r.kind === "contact" ? "contact" : "message",
      reason: r.reason,
      reasonLabel: r.kind === "contact" ? "Message to moderators" : REPORT_REASONS[r.reason as keyof typeof REPORT_REASONS] ?? r.reason,
      note: r.note,
      status: r.status as StaffReportDTO["status"],
      createdAt: r.createdAt.toISOString(),
      resolvedAt: iso(r.resolvedAt),
      resolutionNote: r.resolutionNote,
      room: roomRef(room, institution),
      message:
        r.kind === "message"
          ? { id: r.messageId ?? "", state: msg ? (msg.state as "visible") : "gone", body: r.messageSnapshot, createdAt: iso(msg?.createdAt) }
          : null,
      subject: r.kind === "message" ? { memberId: subject?.id ?? null, name: subject?.name ?? r.subjectName, status: subject?.status ?? null, role: subject?.role ?? null } : null,
      reporter: { name: reporter?.name ?? request?.name ?? null, reference: request?.reference ?? null },
      others: r.messageId ? Math.max(0, (counts.get(r.messageId) ?? 0) - (r.status === "open" ? 1 : 0)) : 0,
    };
  });
}

const memberActionSchema = z.enum(["none", "silence_24h", "silence_7d", "remove", "ban_room"]);

export const resolveSchema = z.object({
  action: z.enum(["dismiss", "remove_message", "resolve"]),
  member: memberActionSchema.default("none"),
  note: z.string().trim().max(LIMITS.reasonNoteMax).nullish(),
});

/** Decisions settle all reports for one message. A reporter cannot close a sibling report. */
async function ensureIndependentReviewer(db: DB, reviewerId: string, messageId: string) {
  const [own] = await db.select({ id: chatReports.id }).from(chatReports)
    .where(and(eq(chatReports.messageId, messageId), eq(chatReports.status, "open"), eq(chatReports.reporterId, reviewerId))).limit(1);
  if (own) throw new ApiError(403, "Someone else has to handle your report.", "own_report");
}

export async function resolveReport(db: DB, user: User, reportId: string, input: z.infer<typeof resolveSchema>): Promise<{ ok: true }> {
  if (!z.uuid().safeParse(reportId).success) throw new ApiError(404, "Report not found.");
  const [ref] = await db.select({ roomId: chatReports.roomId }).from(chatReports).where(eq(chatReports.id, reportId));
  if (!ref) throw new ApiError(404, "Report not found.");
  return roomWrite(db, user, ref.roomId, async (db, user) => {
    const scope = await requireStaff(db, user);
    const [report] = await db.select().from(chatReports).where(eq(chatReports.id, reportId));
    if (!report) throw new ApiError(404, "Report not found.");
    requireRoomInScope(scope, report.roomId);
    if (report.status !== "open") throw new ApiError(409, "This report was already handled.", "already_decided");
    if (report.reporterId === user.id || report.subjectUserId === user.id) throw new ApiError(403, "Someone else has to handle your report.", "own_report");
    if (report.messageId) await ensureIndependentReviewer(db, user.id, report.messageId);
    const now = new Date();
    if (input.action === "remove_message" && report.messageId) {
      const [msg] = await db.select({ m: chatMessages, name: chatMemberships.displayName }).from(chatMessages).leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId)).where(eq(chatMessages.id, report.messageId));
      if (msg && (await changeMessage(db, msg.m.id, { state: "removed", by: user.id, from: ["visible", "held"] }))) {
        await logAction(db, { actorId: user.id, action: "message.remove", roomId: report.roomId, targetUserId: msg.m.authorId, messageId: msg.m.id, reportId, details: { text: msg.m.body, author: msg.name } });
      }
    }
    if (input.action === "dismiss" && report.messageId) {
      // Reports hid it; nothing was wrong, so it comes back.
      const [msg] = await db.select({ state: chatMessages.state, holdReason: chatMessages.holdReason }).from(chatMessages).where(eq(chatMessages.id, report.messageId));
      if (msg?.state === "held" && msg.holdReason === "reports") await changeMessage(db, report.messageId, { state: "visible", by: user.id, from: ["held"] });
    }
    if (input.member !== "none" && report.subjectUserId) {
      const [member] = await db.select({ id: chatMemberships.id }).from(chatMemberships).where(and(eq(chatMemberships.roomId, report.roomId), eq(chatMemberships.userId, report.subjectUserId)));
      if (member) {
        const action: MemberAction =
          input.member === "silence_24h" ? { type: "silence", hours: 24 } : input.member === "silence_7d" ? { type: "silence", hours: 168 } : input.member === "remove" ? { type: "remove", reason: input.note ?? null } : { type: "ban", reason: input.note ?? null };
        await applyMemberAction(db, user, scope, report.roomId, member.id, action);
      }
    }
    const status = input.action === "dismiss" ? "dismissed" : "actioned";
    // The same message's other reports are settled with it.
    await db
      .update(chatReports)
      .set({ status, resolvedBy: user.id, resolvedAt: now, resolutionNote: input.note || null })
      .where(and(eq(chatReports.status, "open"), report.messageId ? eq(chatReports.messageId, report.messageId) : eq(chatReports.id, reportId)));
    await logAction(db, { actorId: user.id, action: `report.${status}`, roomId: report.roomId, targetUserId: report.subjectUserId, reportId, messageId: report.messageId, details: { member: input.member, note: input.note || null } });
    return { ok: true } as const;
  });
}

// ── Held messages ──

export async function listHeld(db: DB, user: User, opts: { roomId?: string } = {}): Promise<StaffHeldDTO[]> {
  const scope = await requireStaff(db, user);
  const rows = await db
    .select({ m: chatMessages, name: chatMemberships.displayName, room: chatRooms, institution: chatInstitutions })
    .from(chatMessages)
    .innerJoin(chatRooms, eq(chatRooms.id, chatMessages.roomId))
    .innerJoin(chatInstitutions, eq(chatInstitutions.id, chatRooms.institutionId))
    .leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId))
    .where(and(eq(chatMessages.state, "held"), scoped(scope, chatMessages.roomId), opts.roomId ? eq(chatMessages.roomId, opts.roomId) : undefined))
    .orderBy(asc(chatMessages.createdAt))
    .limit(200);
  return rows.map(({ m, name, room, institution }) => ({
    id: m.id,
    canReview: m.authorId !== user.id,
    room: roomRef(room, institution),
    author: { memberId: m.memberId, name },
    body: m.body,
    reason: HOLD_REASONS[m.holdReason ?? ""] ?? "Held",
    createdAt: m.createdAt.toISOString(),
  }));
}

export async function decideHeld(db: DB, user: User, messageId: string, action: "release" | "remove"): Promise<{ ok: true }> {
  if (!z.uuid().safeParse(messageId).success) throw new ApiError(404, "Message not found.");
  const [ref] = await db.select({ roomId: chatMessages.roomId }).from(chatMessages).where(eq(chatMessages.id, messageId));
  if (!ref) throw new ApiError(404, "Message not found.");
  return roomWrite(db, user, ref.roomId, async (db, user) => {
    const scope = await requireStaff(db, user);
    const [row] = await db.select({ m: chatMessages, name: chatMemberships.displayName }).from(chatMessages).leftJoin(chatMemberships, eq(chatMemberships.id, chatMessages.memberId)).where(eq(chatMessages.id, messageId));
    if (!row) throw new ApiError(404, "Message not found.");
    requireRoomInScope(scope, row.m.roomId);
    if (row.m.authorId === user.id) throw new ApiError(403, "Someone else has to review your message.", "own_message");
    if (row.m.state !== "held") throw new ApiError(409, "This message was already handled.", "already_decided");
    const now = new Date();
    await ensureIndependentReviewer(db, user.id, messageId);
    const changed = await changeMessage(db, messageId, { state: action === "release" ? "visible" : "removed", by: user.id, from: ["held"] });
    if (!changed) throw new ApiError(409, "This message was already handled.", "already_decided");
    if (action === "release") {
      await db.update(chatReports).set({ status: "dismissed", resolvedBy: user.id, resolvedAt: now }).where(and(eq(chatReports.messageId, messageId), eq(chatReports.status, "open")));
      await logAction(db, { actorId: user.id, action: "message.release", roomId: row.m.roomId, targetUserId: row.m.authorId, messageId });
    } else {
      await db.update(chatReports).set({ status: "actioned", resolvedBy: user.id, resolvedAt: now }).where(and(eq(chatReports.messageId, messageId), eq(chatReports.status, "open")));
      await logAction(db, { actorId: user.id, action: "message.remove", roomId: row.m.roomId, targetUserId: row.m.authorId, messageId, details: { text: row.m.body, author: row.name, held: row.m.holdReason } });
    }
    return { ok: true } as const;
  });
}

// ── Members ──

export async function staffMembers(db: DB, user: User, roomId: string): Promise<StaffMemberDTO[]> {
  const scope = await requireStaff(db, user);
  requireRoomInScope(scope, roomId);
  const rows = await db
    .select()
    .from(chatMemberships)
    .where(eq(chatMemberships.roomId, roomId))
    .orderBy(sql`${chatMemberships.status} = 'active' desc`, sql`${chatMemberships.role} = 'moderator' desc`, sql`lower(${chatMemberships.displayName})`)
    .limit(2000);
  return rows.map((m) => ({
    id: m.id,
    name: m.displayName,
    email: m.verifiedEmail,
    role: m.role === "moderator" ? "moderator" : "member",
    status: m.status as StaffMemberDTO["status"],
    verifiedVia: m.verifiedVia,
    verifiedAt: m.verifiedAt.toISOString(),
    verifiedUntil: m.verifiedUntil.toISOString(),
    silencedUntil: iso(m.silencedUntil && m.silencedUntil > new Date() ? m.silencedUntil : null),
    joinedAt: m.joinedAt.toISOString(),
    endedAt: iso(m.endedAt),
    endedReason: m.endedReason,
  }));
}

export const memberActionInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("silence"), hours: z.number().int().min(1).max(24 * 30) }),
  z.object({ type: z.literal("unsilence") }),
  z.object({ type: z.literal("remove"), reason: z.string().trim().max(LIMITS.reasonNoteMax).nullish(), removeMessages: z.boolean().optional() }),
  z.object({ type: z.literal("ban"), reason: z.string().trim().max(LIMITS.reasonNoteMax).nullish(), removeMessages: z.boolean().optional() }),
  z.object({ type: z.literal("unban") }),
  z.object({ type: z.literal("rename"), name: z.string().max(100) }),
  z.object({ type: z.literal("role"), role: z.enum(["member", "moderator"]) }),
]);
export type MemberAction = z.infer<typeof memberActionInput>;

export async function moderateMember(db: DB, user: User, roomId: string, memberId: string, action: MemberAction): Promise<{ ok: true }> {
  return roomWrite(db, user, roomId, async (db, user) => {
    const scope = await requireStaff(db, user);
    requireRoomInScope(scope, roomId);
    await applyMemberAction(db, user, scope, roomId, memberId, action);
    return { ok: true } as const;
  });
}

async function applyMemberAction(db: DB, user: User, scope: StaffScope, roomId: string, memberId: string, action: MemberAction) {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) throw new ApiError(404, "Member not found.");
  const [member] = await db.select().from(chatMemberships).where(and(eq(chatMemberships.id, memberId), eq(chatMemberships.roomId, roomId)));
  if (!member) throw new ApiError(404, "Member not found.");
  if (member.userId === user.id) throw new ApiError(403, "You can’t moderate yourself.", "self");
  if (member.role === "moderator" && !scope.admin) throw new ApiError(403, "Only administrators can moderate moderators.", "admin_only");
  const [room] = await db.select().from(chatRooms).where(eq(chatRooms.id, roomId));
  const now = new Date();
  const log = (name: string, details: Record<string, unknown> = {}) => logAction(db, { actorId: user.id, action: name, roomId, targetUserId: member.userId, details: { member: member.displayName, ...details } });
  switch (action.type) {
    case "silence": {
      const until = new Date(now.getTime() + action.hours * 3_600_000);
      await db.update(chatMemberships).set({ silencedUntil: until, updatedAt: now }).where(eq(chatMemberships.id, member.id));
      await log("member.silence", { hours: action.hours });
      return;
    }
    case "unsilence":
      await db.update(chatMemberships).set({ silencedUntil: null, updatedAt: now }).where(eq(chatMemberships.id, member.id));
      await log("member.unsilence");
      return;
    case "remove":
    case "ban": {
      const status = action.type === "ban" ? "banned" : "removed";
      if (member.status === status) return;
      await db.transaction(async (txRaw) => {
        const tx = txRaw as unknown as DB;
        await tx.update(chatMemberships).set({ status, role: "member", endedAt: now, endedReason: action.reason || status, silencedUntil: null, updatedAt: now }).where(eq(chatMemberships.id, member.id));
        await tx
          .update(chatApplications)
          .set({ status: "cancelled", decidedAt: now, decidedBy: user.id, updatedAt: now })
          .where(and(eq(chatApplications.roomId, roomId), eq(chatApplications.userId, member.userId), eq(chatApplications.status, "pending")));
      });
      let removed = 0;
      if (action.removeMessages) removed = await removeMemberMessages(db, roomId, member.id, user.id);
      await log(action.type === "ban" ? "member.ban" : "member.remove", { reason: action.reason || null, removedMessages: removed });
      if (member.status === "active") await notifyChat(db, member.userId, { title: "Removed from class chat", body: roomLabel(room), roomId, dedupeKey: `chat-removed:${member.id}:${now.getTime()}` });
      return;
    }
    case "unban":
      if (member.status !== "banned") return;
      await db.update(chatMemberships).set({ status: "removed", updatedAt: now }).where(eq(chatMemberships.id, member.id));
      await log("member.unban");
      return;
    case "rename": {
      const name = checkDisplayName(action.name);
      if (!name.ok) throw new ApiError(400, name.message, "display_name");
      await nameAvailable(db, roomId, member.userId, name.value);
      try {
        await db.update(chatMemberships).set({ displayName: name.value, updatedAt: now }).where(eq(chatMemberships.id, member.id));
      } catch (e) {
        if (isUniqueViolation(e)) throw new ApiError(409, "This name is taken in this chat.", "name_taken");
        throw e;
      }
      await log("member.rename", { from: member.displayName, to: name.value });
      return;
    }
    case "role":
      if (!scope.admin) throw new ApiError(403, "Only administrators can change roles.", "admin_only");
      if (member.status !== "active") throw new ApiError(409, "Only current members can moderate.", "not_member");
      if (action.role === "moderator") {
        const [target] = await db.select().from(users).where(eq(users.id, member.userId));
        if (!target) throw new ApiError(404, "Member not found.");
        await requireReader(db, target, roomId);
      }
      await db.update(chatMemberships).set({ role: action.role, updatedAt: now }).where(eq(chatMemberships.id, member.id));
      await log("member.role", { role: action.role });
      return;
  }
}

/** Remove every message a member posted in a room, as one change. */
export async function removeMemberMessages(db: DB, roomId: string, memberId: string, by: string | null): Promise<number> {
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    const [r] = await tx.update(chatRooms).set({ lastEventSeq: sql`${chatRooms.lastEventSeq} + 1` }).where(eq(chatRooms.id, roomId)).returning({ seq: chatRooms.lastEventSeq });
    const rows = await tx
      .update(chatMessages)
      .set({ state: "removed", body: "", bodyHash: null, holdReason: null, changedSeq: r.seq, changedAt: new Date(), changedBy: by })
      .where(and(eq(chatMessages.roomId, roomId), eq(chatMessages.memberId, memberId), inArray(chatMessages.state, ["visible", "held"])))
      .returning({ id: chatMessages.id });
    return rows.length;
  });
}

export const roomNotesSchema = z.object({
  pinnedNotice: z.string().max(LIMITS.pinnedMax * 2).nullish(),
  verificationNote: z.string().max(LIMITS.verificationNoteMax * 2).nullish(),
});

/** What moderators may change about their room: the pinned notice and how enrollment is confirmed. */
export async function updateRoomNotes(db: DB, user: User, roomId: string, input: z.infer<typeof roomNotesSchema>): Promise<{ ok: true }> {
  const scope = await requireStaff(db, user);
  requireRoomInScope(scope, roomId);
  const patch: Partial<ChatRoom> = { updatedAt: new Date() };
  if (input.pinnedNotice !== undefined) {
    const text = input.pinnedNotice ? cleanBody(input.pinnedNotice) : "";
    if (text.length > LIMITS.pinnedMax) throw new ApiError(400, `Keep the notice under ${LIMITS.pinnedMax} characters.`);
    patch.pinnedNotice = text || null;
    patch.pinnedAt = text ? new Date() : null;
  }
  if (input.verificationNote !== undefined) {
    const text = input.verificationNote ? cleanBody(input.verificationNote) : "";
    if (text.length > LIMITS.verificationNoteMax) throw new ApiError(400, `Keep the note under ${LIMITS.verificationNoteMax} characters.`);
    patch.verificationNote = text || null;
  }
  await db.update(chatRooms).set(patch).where(eq(chatRooms.id, roomId));
  await logAction(db, { actorId: user.id, action: "room.notes", roomId, details: { pinnedNotice: patch.pinnedNotice ?? undefined, verificationNote: patch.verificationNote ?? undefined } });
  return { ok: true };
}

