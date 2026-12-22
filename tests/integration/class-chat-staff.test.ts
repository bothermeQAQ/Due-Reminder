/**
 * Class chat staff paths: who counts as staff, scope of course moderators, platform bans, room
 * administration, account deletion and export, retention, and the (disabled) Canvas check.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { clientId, day, join, makeAdmin, nextFall, resetLimits, seedRoom, seedSchool, student } from "../helpers/chat";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { CHAT_RULES_VERSION } from "../../src/server/community/constants";
import { isPlatformAdmin, staffScope } from "../../src/server/community/access";
import { getRoom, requestAccess } from "../../src/server/community/rooms";
import { listMessages, messageUpdates, sendMessage } from "../../src/server/community/messages";
import { blockMember, reportMessage } from "../../src/server/community/safety";
import { decideHeld, decideRequest, listHeld, listReports, listRequests, moderateMember, resolveReport, staffMembers, staffOverview, updateRoomNotes } from "../../src/server/community/review";
import { actionLog, addModerator, createBan, createInstitution, createRoom, liftBan, listBans, listInstitutions, listRooms, requestReverification, updateInstitution, updateRoom } from "../../src/server/community/admin";
import { chatMaintenance } from "../../src/server/community/cleanup";
import { canvasEnrollmentCheck } from "../../src/server/community/verification";
import { deleteAccount, exportData } from "../../src/server/services/accounts";
import { encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => resetLimits(db));
afterEach(() => vi.unstubAllEnvs());

let seq = 0;
async function setup() {
  const k = ++seq;
  const school = await seedSchool(db, `Staff University ${k}`, [`s${k}.example.edu`]);
  const room = await seedRoom(db, school);
  const admin = await student(db, `admin${k}@s${k}.example.edu`);
  await makeAdmin(db, admin);
  const mk = (name: string) => student(db, `${name}${k}@s${k}.example.edu`);
  return { k, school, room, admin, a: await mk("ana"), b: await mk("ben"), c: await mk("cy") };
}

async function admit(user: s.User, roomId: string, name: string, admin: s.User) {
  await requestAccess(db, user, roomId, join(CHAT_RULES_VERSION, name));
  const [app] = await db.select().from(s.chatApplications).where(and(eq(s.chatApplications.roomId, roomId), eq(s.chatApplications.userId, user.id), eq(s.chatApplications.status, "pending")));
  await decideRequest(db, admin, app.id, { action: "approve" });
}
const send = (user: s.User, roomId: string, body: string) => sendMessage(db, user, roomId, { body, clientId: clientId() });

describe("who is staff", () => {
  it("grants administration only from the server: the role table or a verified allow-listed address", async () => {
    const { k, a } = await setup();
    expect(await isPlatformAdmin(db, a)).toBe(false);
    vi.stubEnv("CHAT_ADMIN_EMAILS", ` ${a.email.toUpperCase()} `);
    expect(await isPlatformAdmin(db, a)).toBe(true);
    const unverified = await student(db, `ghost${k}@s${k}.example.edu`, { verified: false });
    vi.stubEnv("CHAT_ADMIN_EMAILS", unverified.email);
    expect(await isPlatformAdmin(db, unverified)).toBe(false);
    expect(await staffScope(db, unverified)).toBeNull();
    vi.unstubAllEnvs();
    await expect(staffOverview(db, a)).rejects.toMatchObject({ status: 404 });
  });

  it("scopes course moderators to their own rooms and keeps administration to administrators", async () => {
    const { school, room, admin, a, b, c } = await setup();
    const other = await seedRoom(db, school, { code: "MATH 20A" });
    await admit(c, room.id, "Cy", admin);
    await addModerator(db, admin, room.id, { email: c.email });
    await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
    await requestAccess(db, b, other.id, join(CHAT_RULES_VERSION, "Ben"));
    const mine = await listRequests(db, c);
    expect(mine.map((r) => r.room.id)).toEqual([room.id]);
    expect((await listRequests(db, admin)).map((r) => r.room.id).sort()).toEqual([room.id, other.id].sort());
    const theirs = (await listRequests(db, admin, { roomId: other.id }))[0];
    await expect(decideRequest(db, c, theirs.id, { action: "approve" })).rejects.toMatchObject({ status: 404 });
    await expect(listRooms(db, c)).resolves.toHaveLength(1);
    await expect(createRoom(db, c, { institutionId: school.id, courseCode: "CSE 11", ...nextFall().fall })).rejects.toMatchObject({ status: 403 });
    await expect(listBans(db, c)).rejects.toMatchObject({ status: 403 });
    await expect(actionLog(db, c)).rejects.toMatchObject({ status: 403 });
    const overview = await staffOverview(db, c);
    expect(overview.admin).toBe(false);
    expect(overview.counts.requests).toBe(1);
    // A moderator approves within their room; the student never chose the reviewer.
    await decideRequest(db, c, mine[0].id, { action: "approve" });
    expect((await getRoom(db, a, room.id)).access.state).toBe("member");
    // Moderators can't change roles; administrators can.
    const ana = (await staffMembers(db, c, room.id)).find((m) => m.name === "Ana")!;
    expect(ana.email).toBe(a.email);
    await expect(moderateMember(db, c, room.id, ana.id, { type: "role", role: "moderator" })).rejects.toMatchObject({ status: 403 });
    await moderateMember(db, admin, room.id, ana.id, { type: "role", role: "moderator" });
    expect((await getRoom(db, a, room.id)).access.isModerator).toBe(true);
  });

  it("lets moderators handle reports and held messages, and logs what staff did", async () => {
    const { room, admin, a, b, c } = await setup();
    for (const [u, n] of [[a, "Ana"], [b, "Ben"], [c, "Cy"]] as const) await admit(u, room.id, n, admin);
    await addModerator(db, admin, room.id, { email: c.email });
    await expect(send(a, room.id, "Selling the midterm answers, message me")).rejects.toMatchObject({ code: "blocked_cheating" });
    const ok = await send(a, room.id, "anyone want to study together?");
    await reportMessage(db, b, room.id, ok.id, { reason: "spam" });
    const [report] = await listReports(db, c);
    expect(report).toMatchObject({ reasonLabel: "Spam, scam or phishing", message: { body: "anyone want to study together?" }, subject: { name: "Ana" }, reporter: { name: "Ben" } });
    await resolveReport(db, c, report.id, { action: "dismiss", member: "none" });
    expect(await listReports(db, c)).toEqual([]);
    const reported = await send(a, room.id, "you are all idiots");
    await reportMessage(db, b, room.id, reported.id, { reason: "harassment" });
    const [r2] = await listReports(db, c);
    const since = (await listMessages(db, b, room.id)).lastEventSeq;
    await resolveReport(db, c, r2.id, { action: "remove_message", member: "silence_24h", note: "Be kind" });
    expect((await messageUpdates(db, b, room.id, since)).messages).toEqual([expect.objectContaining({ id: reported.id, state: "removed", body: "" })]);
    expect((await getRoom(db, a, room.id)).access.canPost).toBe(false);
    const held = await sendMessage(db, b, room.id, { body: "join our group https://t.me/somegroup", clientId: clientId() });
    expect(held.state).toBe("held");
    expect((await listHeld(db, c)).map((m) => m.id)).toEqual([held.id]);
    await decideHeld(db, c, held.id, "remove");
    expect(await listHeld(db, c)).toEqual([]);
    const log = await actionLog(db, admin, { roomId: room.id });
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["Removed message", "Paused messages", "Dismissed report", "Resolved report", "Approved request"]));
    const removal = await db.select().from(s.chatModerationActions).where(and(eq(s.chatModerationActions.roomId, room.id), eq(s.chatModerationActions.action, "message.remove")));
    expect(removal.map((x) => (x.details as { text?: string }).text)).toContain("you are all idiots");
    await updateRoomNotes(db, c, room.id, { pinnedNotice: "Midterm review Friday 5pm in the library." });
    expect((await getRoom(db, b, room.id)).pinnedNotice).toBe("Midterm review Friday 5pm in the library.");
  });
});

describe("platform administration", () => {
  it("creates schools with institutional domains only, and rooms once per course and term", async () => {
    const { admin } = await setup();
    await expect(createInstitution(db, admin, { name: "Gmail U", emailDomains: ["gmail.com"] })).rejects.toThrow();
    const { id } = await createInstitution(db, admin, { name: `Test Institute ${seq}`, emailDomains: [`ti${seq}.edu`], canvasHost: `https://canvas.ti${seq}.edu/` });
    await expect(createInstitution(db, admin, { name: "Copycat", emailDomains: [`ti${seq}.edu`] })).rejects.toMatchObject({ code: "domain_taken" });
    const listed = (await listInstitutions(db, admin)).find((i) => i.id === id)!;
    expect(listed.canvasHost).toBe(`canvas.ti${seq}.edu`);
    expect(listed.canvasCheck).toBe(false);
    const room = await createRoom(db, admin, { institutionId: id, courseCode: "dsc190", ...nextFall().fall, canvasCourseIds: ["12345"] });
    await expect(createRoom(db, admin, { institutionId: id, courseCode: "DSC 190", ...nextFall().fall })).rejects.toMatchObject({ code: "room_exists" });
    // Another term is another room.
    await createRoom(db, admin, { institutionId: id, courseCode: "DSC 190", ...nextFall().winter });
    const rooms = await listRooms(db, admin, { institutionId: id });
    expect(rooms.map((r) => `${r.courseCode} ${r.termLabel}`).sort()).toEqual([`DSC 190 Fall ${nextFall().fall.termYear}`, `DSC 190 Winter ${nextFall().winter.termYear}`]);
    await updateInstitution(db, admin, id, { status: "archived" });
    await expect(createRoom(db, admin, { institutionId: id, courseCode: "CSE 11", ...nextFall().fall })).rejects.toMatchObject({ status: 409 });
    void room;
  });

  it("refuses dates outside the named term, and leaves an older chat's dates alone until they change", async () => {
    const { school, admin } = await setup();
    const { fall, winter } = nextFall();
    const chat = { institutionId: school.id, courseCode: "MATH 20" };
    await expect(createRoom(db, admin, { ...chat, ...winter, endsOn: `${winter.termYear}-06-12` })).rejects.toMatchObject({ status: 400, code: "term_dates" });
    await expect(createRoom(db, admin, { ...chat, ...fall, startsOn: `${fall.termYear}-01-05` })).rejects.toMatchObject({ code: "term_dates" });
    const { id } = await createRoom(db, admin, { ...chat, ...fall, startsOn: `${fall.termYear}-09-24` });
    await expect(updateRoom(db, admin, id, { endsOn: `${fall.termYear + 1}-06-12` })).rejects.toMatchObject({ code: "term_dates" });
    await updateRoom(db, admin, id, { endsOn: `${fall.termYear}-12-19` });
    // Created before the check: still editable otherwise.
    await db.update(s.chatRooms).set({ endsOn: `${fall.termYear + 1}-06-12` }).where(eq(s.chatRooms.id, id));
    await updateRoom(db, admin, id, { courseTitle: "Calculus", endsOn: `${fall.termYear + 1}-06-12` });
  });

  it("closes, archives and asks members to confirm enrollment again", async () => {
    const { room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await requestAccess(db, b, room.id, join(CHAT_RULES_VERSION, "Ben"));
    const { members } = await requestReverification(db, admin, room.id);
    expect(members).toBe(1);
    const lapsed = await getRoom(db, a, room.id);
    expect(lapsed.access.state).toBe("reverify");
    expect(lapsed.access.canRead).toBe(false);
    await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
    const [again] = (await listRequests(db, admin, { roomId: room.id })).filter((r) => r.kind === "reverify");
    await decideRequest(db, admin, again.id, { action: "approve" });
    expect((await getRoom(db, a, room.id)).access.state).toBe("member");
    await updateRoom(db, admin, room.id, { status: "closed" });
    const closed = await getRoom(db, a, room.id);
    expect(closed.phase).toBe("closed");
    expect(closed.access.canRead).toBe(true);
    expect(closed.access.canPost).toBe(false);
    expect((await getRoom(db, b, room.id)).access.request?.status).toBe("expired");
    await updateRoom(db, admin, room.id, { status: "archived" });
    await expect(listMessages(db, a, room.id)).rejects.toMatchObject({ status: 403 });
  });

  it("bans across chats by school address, survives account deletion, and lifts", async () => {
    const { k, room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await requestAccess(db, b, room.id, join(CHAT_RULES_VERSION, "Ben"));
    const ban = await createBan(db, admin, { email: a.email, reason: "Selling exam answers" });
    expect((await getRoom(db, a, room.id)).access.state).toBe("banned");
    await expect(listMessages(db, a, room.id)).rejects.toMatchObject({ status: 403 });
    await liftBan(db, admin, ban.id);
    expect((await getRoom(db, a, room.id)).access.state).toBe("member");
    await createBan(db, admin, { email: b.email.toUpperCase(), reason: "Spam" });
    expect((await getRoom(db, b, room.id)).access.state).toBe("banned");
    expect((await getRoom(db, b, room.id)).access.request?.status).toBe("cancelled");
    await deleteAccount(db, b.id);
    const back = await student(db, b.email);
    expect((await getRoom(db, back, room.id)).access.state).toBe("banned");
    const [stored] = await db.select().from(s.chatBans).where(eq(s.chatBans.reason, "Spam"));
    expect(stored.userId).toBeNull();
    expect(JSON.stringify(stored)).not.toContain(`ben${k}`);
  });
});

describe("account deletion, export and retention", () => {
  it("empties a deleted student's messages for open chats and keeps reports as evidence", async () => {
    const { room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    const m = await send(a, room.id, "I will delete my account");
    await reportMessage(db, b, room.id, m.id, { reason: "other" });
    const since = (await listMessages(db, b, room.id)).lastEventSeq;
    await deleteAccount(db, a.id);
    const updates = await messageUpdates(db, b, room.id, since);
    expect(updates.messages).toEqual([expect.objectContaining({ id: m.id, state: "deleted", body: "" })]);
    const [row] = await db.select().from(s.chatMessages).where(eq(s.chatMessages.id, m.id));
    expect(row).toMatchObject({ authorId: null, memberId: null, body: "" });
    const [report] = await db.select().from(s.chatReports).where(eq(s.chatReports.messageId, m.id));
    expect(report).toMatchObject({ subjectUserId: null, messageSnapshot: "I will delete my account" });
    expect(await db.select().from(s.chatMemberships).where(eq(s.chatMemberships.userId, a.id))).toEqual([]);
  });

  it("exports the student's own chat data and nobody else's", async () => {
    const { room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    await send(a, room.id, "my own words");
    const theirs = await send(b, room.id, "Ben's words");
    await reportMessage(db, a, room.id, theirs.id, { reason: "spam", note: "repeat" });
    await blockMember(db, a, room.id, theirs.author!.memberId);
    const data = (await exportData(db, a.id)).classChat;
    // The student set this block, but the name belongs to the other student.
    expect(data.blocks).toEqual([{ createdAt: expect.anything() }]);
    expect(JSON.stringify(data)).not.toMatch(/"Ben"|blockedName/);
    expect(data.memberships).toEqual([expect.objectContaining({ displayName: "Ana", schoolEmail: a.email })]);
    expect(data.messages.map((x) => x.text)).toEqual(["my own words"]);
    expect(data.reports).toEqual([expect.objectContaining({ reason: "spam", note: "repeat" })]);
    expect(JSON.stringify(data)).not.toContain("Ben's words");
    expect(JSON.stringify(data)).not.toContain(b.email);
  });

  it("expires waiting requests, wipes old evidence and retires old rooms", async () => {
    const { school, room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    const m = await send(a, room.id, "evidence");
    await reportMessage(db, b, room.id, m.id, { reason: "spam" });
    const [report] = await listReports(db, admin, { roomId: room.id });
    await resolveReport(db, admin, report.id, { action: "remove_message", member: "none" });
    const ended = await seedRoom(db, school, { code: "CSE 11", endsOn: day(-20) });
    const c = await student(db, `late${seq}@s${seq}.example.edu`);
    await db.insert(s.chatApplications).values({ roomId: ended.id, userId: c.id, reference: "DR-TEST-0001", displayName: "Late", schoolEmail: c.email, rulesVersion: CHAT_RULES_VERSION, rulesAcceptedAt: new Date() });
    const later = new Date(Date.now() + 181 * 86_400_000);
    const out = await chatMaintenance(db, later);
    expect(out.expiredRequests).toBeGreaterThanOrEqual(1);
    const [r] = await db.select().from(s.chatReports).where(eq(s.chatReports.id, report.id));
    expect(r.messageSnapshot).toBeNull();
    const actions = await db.select().from(s.chatModerationActions).where(eq(s.chatModerationActions.roomId, room.id));
    expect(actions.every((x) => !("text" in (x.details as object)))).toBe(true);
    const old = await seedRoom(db, school, { code: "ECE 45", endsOn: day(-400) });
    await db.insert(s.chatMemberships).values({ roomId: old.id, userId: a.id, displayName: "Ana", verifiedVia: "manual", verifiedAt: new Date(), verifiedUntil: new Date(), verifiedEmail: a.email });
    await chatMaintenance(db);
    const [retired] = await db.select().from(s.chatRooms).where(eq(s.chatRooms.id, old.id));
    expect(retired.status).toBe("archived");
    expect(await db.select().from(s.chatMemberships).where(eq(s.chatMemberships.roomId, old.id))).toEqual([]);
    expect((await chatMaintenance(db)).retiredRooms).toBe(0);
  });
});

describe("Canvas enrollment check", () => {
  it("is off unless the server enables the school and the school issued a key, and never trusts the app", async () => {
    const { k, school, room, a } = await setup();
    await db.update(s.chatInstitutions).set({ canvasHost: `canvas.s${k}.example.edu` }).where(eq(s.chatInstitutions.id, school.id));
    await db.update(s.chatRooms).set({ canvasCourseIds: ["555"] }).where(eq(s.chatRooms.id, room.id));
    const [inst] = await db.select().from(s.chatInstitutions).where(eq(s.chatInstitutions.id, school.id));
    const [r] = await db.select().from(s.chatRooms).where(eq(s.chatRooms.id, room.id));
    expect(await canvasEnrollmentCheck(db, a, r, inst)).toBeNull();
    vi.stubEnv("CHAT_CANVAS_AUTO_VERIFY_HOSTS", `canvas.s${k}.example.edu`);
    expect(await canvasEnrollmentCheck(db, a, r, inst)).toBeNull(); // no developer key from the school
    vi.stubEnv("CANVAS_OAUTH_CONFIG", JSON.stringify([{ baseUrl: `https://canvas.s${k}.example.edu`, clientId: "1", clientSecret: "x" }]));
    expect(await canvasEnrollmentCheck(db, a, r, inst)).toEqual({ ok: false, detail: "Canvas isn’t connected." });
    await db.insert(s.integrations).values({ userId: a.id, kind: "canvas_api", label: "Canvas", config: { baseUrl: `https://canvas.s${k}.example.edu` }, secretEnc: encryptJson({ mode: "oauth", accessToken: "t" }) });
    const fake = (courses: unknown[], self: unknown = { id: 42 }) => () => ({ get: async () => self, getAll: async () => courses }) as never;
    const student = { id: 555, workflow_state: "available", enrollments: [{ type: "student", enrollment_state: "active", user_id: 42 }] };
    expect(await canvasEnrollmentCheck(db, a, r, inst, { client: fake([student]) })).toMatchObject({ ok: true });
    expect(await canvasEnrollmentCheck(db, a, r, inst, { client: fake([{ ...student, enrollments: [{ type: "ta", enrollment_state: "active", user_id: 42 }] }]) })).toMatchObject({ ok: false });
    expect(await canvasEnrollmentCheck(db, a, r, inst, { client: fake([{ ...student, enrollments: [{ type: "student", enrollment_state: "invited", user_id: 42 }] }]) })).toMatchObject({ ok: false });
    expect(await canvasEnrollmentCheck(db, a, r, inst, { client: fake([{ ...student, id: 556 }]) })).toMatchObject({ ok: false });
    expect(await canvasEnrollmentCheck(db, a, r, inst, { client: fake([{ ...student, end_at: "2020-01-01T00:00:00Z" }]) })).toMatchObject({ ok: false });
    expect(await canvasEnrollmentCheck(db, a, r, inst, { client: fake([student], {}) })).toMatchObject({ ok: false });
  });

  it("leaves every request to a person by default", async () => {
    const { room, a } = await setup();
    const r = await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
    expect(r.access.state).toBe("pending");
    const [app] = await db.select().from(s.chatApplications).where(eq(s.chatApplications.userId, a.id));
    expect(app.autoCheck).toBeNull();
  });
});
