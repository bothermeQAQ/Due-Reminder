/** Regression tests for a change in access while a student or reviewer is using class chats. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { clientId, day, join, makeAdmin, nextFall, seedRoom, seedSchool, student } from "../helpers/chat";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { roomAccess, staffScope } from "../../src/server/community/access";
import { addModerator, createBan, createRoom, getStaffRoom, requestReverification, updateInstitution } from "../../src/server/community/admin";
import { chatMaintenance } from "../../src/server/community/cleanup";
import { CHAT_RULES_VERSION } from "../../src/server/community/constants";
import { listMessages, messageUpdates, sendMessage } from "../../src/server/community/messages";
import { decideHeld, decideRequest, listReports, moderateMember, resolveReport } from "../../src/server/community/review";
import { chatDirectory, getRoom, leaveRoom, rejoinRoom, requestAccess } from "../../src/server/community/rooms";
import { blockMember, reportMessage, roomMembers } from "../../src/server/community/safety";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

let index = 0;
async function setup() {
  const domain = `guard${++index}.example.edu`;
  const school = await seedSchool(db, `Guard University ${index}`, [domain]);
  const room = await seedRoom(db, school);
  const admin = await student(db, `admin@${domain}`);
  await makeAdmin(db, admin);
  const ask = async (user: s.User, name: string) => {
    const result = await requestAccess(db, user, room.id, join(CHAT_RULES_VERSION, name));
    expect(result.access.request?.status).toBe("pending");
    return result.access.request!.id;
  };
  const admit = async (name: string) => {
    const user = await student(db, `${name.toLowerCase()}@${domain}`);
    await decideRequest(db, admin, await ask(user, name), { action: "approve" });
    return user;
  };
  return { school, room, admin, domain, ask, admit };
}

async function replySetup() {
  const { room, admit } = await setup();
  const sender = await admit("Ana");
  const other = await admit("Ben");
  const original = await sendMessage(db, other, room.id, { body: "Tuesday study session", clientId: clientId() });
  const input = { body: "Can we meet after class?", clientId: clientId(), replyToId: original.id };
  const reply = await sendMessage(db, sender, room.id, input);
  expect(reply.replyTo?.excerpt).toBe(original.body);
  return { room, sender, original, input, reply };
}

describe("chat authorization changes", () => {
  it("keeps section and all-course rooms separate, including admission and quoted text", async () => {
    const { school, admin, domain, room } = await setup();
    const course = { institutionId: school.id, courseCode: room.courseCode, ...nextFall().fall };
    const first = await createRoom(db, admin, { ...course, section: " a01 " });
    const second = await createRoom(db, admin, { ...course, section: "A02" });
    await expect(createRoom(db, admin, { ...course, section: "A01" })).rejects.toMatchObject({ code: "room_exists" });
    await expect(createRoom(db, admin, { ...course, endsOn: "2027-02-30" })).rejects.toThrow();
    expect((await getStaffRoom(db, admin, first.id))).toMatchObject({ section: "A01", baseTermLabel: `Fall ${course.termYear}`, termLabel: `Fall ${course.termYear} · A01` });
    const user = await student(db, `alex@${domain}`);
    await expect(requestAccess(db, user, first.id, join(CHAT_RULES_VERSION, "Alex", { section: "A02" }))).rejects.toMatchObject({ code: "section" });
    const request = await requestAccess(db, user, first.id, join(CHAT_RULES_VERSION, "Alex"));
    expect(request.access.request).toMatchObject({ section: "A01", status: "pending" });
    await decideRequest(db, admin, request.access.request!.id, { action: "approve" });
    const msg = await sendMessage(db, user, first.id, { clientId: clientId(), body: "Section one notes" });
    for (const other of [second, room]) await expect(listMessages(db, user, other.id)).rejects.toMatchObject({ status: 403 });
    const next = await requestAccess(db, user, second.id, join(CHAT_RULES_VERSION, "Alex"));
    await decideRequest(db, admin, next.access.request!.id, { action: "approve" });
    await expect(sendMessage(db, user, second.id, { clientId: clientId(), body: "A new reply", replyToId: msg.id })).rejects.toMatchObject({ code: "reply_gone" });
  });

  it("a role cannot replace manual approval or undo a ban", async () => {
    const { room, admin, domain, admit } = await setup();
    const outsider = await student(db, `alex@${domain}`);
    await expect(addModerator(db, admin, room.id, { email: outsider.email, displayName: "Alex" })).rejects.toMatchObject({ code: "not_member" });
    expect((await getRoom(db, outsider, room.id)).access.canRead).toBe(false);
    const member = await admit("Morgan");
    const memberId = (await getRoom(db, member, room.id)).me!.id;
    await moderateMember(db, admin, room.id, memberId, { type: "ban" });
    await expect(addModerator(db, admin, room.id, { email: member.email, displayName: "Morgan" })).rejects.toMatchObject({ code: "not_member" });
    expect((await getRoom(db, member, room.id)).access.state).toBe("banned_room");
  });

  it("suspends legacy automatic memberships and leaves only approved members in the roster", async () => {
    const { room, admin, admit } = await setup();
    const student = await admit("Ana");
    const old = await admit("Ben");
    const banned = await admit("Cy");
    await db.update(s.chatMemberships).set({ verifiedVia: "canvas" }).where(eq(s.chatMemberships.userId, old.id));
    await createBan(db, admin, { email: banned.email, reason: "Spam" });
    await expect(listMessages(db, old, room.id)).rejects.toMatchObject({ status: 403 });
    expect((await getRoom(db, old, room.id)).access.canRequest).toBe(true);
    expect((await roomMembers(db, student, room.id)).members.map(m => m.name)).toEqual(["Ana"]);
  });

  it("filters expired rooms before applying the directory limit", async () => {
    const { school, room, admin } = await setup();
    await db.insert(s.chatRooms).values(Array.from({ length: 205 }, (_, i) => ({
      institutionId: school.id, courseCode: `BIO ${i}`, offeringKey: `${school.id}-old-${i}`,
      termSeason: "fall", termYear: 2025, termLabel: "Fall 2025", endsOn: day(-10),
    })));
    expect((await chatDirectory(db, admin, "")).rooms.map(r => r.id)).toEqual([room.id]);
  });

  it("does not return classmates' excerpts on retry after leaving", async () => {
    const { room, sender, input } = await replySetup();
    await leaveRoom(db, sender, room.id);
    await expect(listMessages(db, sender, room.id)).rejects.toMatchObject({ status: 403 });
    await expect(sendMessage(db, sender, room.id, input)).rejects.toMatchObject({ status: 403 });
  });

  it("applies the current block list when replaying a successful send", async () => {
    const { room, sender, original, input, reply } = await replySetup();
    const page = await listMessages(db, sender, room.id);
    await blockMember(db, sender, room.id, original.author!.memberId);
    const updates = await messageUpdates(db, sender, room.id, page.lastEventSeq);
    expect(updates.blockVersion).not.toBe(page.blockVersion);
    await expect(sendMessage(db, sender, room.id, { ...input, clientId: clientId(), body: "A different reply" })).rejects.toMatchObject({ code: "reply_gone" });
    const hidden = { id: reply.id, replyTo: { available: false, name: null, excerpt: null } };
    expect((await listMessages(db, sender, room.id)).messages[0]).toMatchObject(hidden);
    expect(await sendMessage(db, sender, room.id, input)).toMatchObject(hidden);
  });

  it("a moderator cannot dismiss reports about their own automatically held message", async () => {
    const { room, admin, admit } = await setup();
    const mod = await admit("Morgan");
    await addModerator(db, admin, room.id, { email: mod.email });
    const msg = await sendMessage(db, mod, room.id, { body: "Notes for this week", clientId: clientId() });
    for (const name of ["Ana", "Ben", "Cy"]) await reportMessage(db, await admit(name), room.id, msg.id, { reason: "spam" });
    const [report] = await db.select().from(s.chatReports).where(eq(s.chatReports.messageId, msg.id));
    expect(await listReports(db, mod, { roomId: room.id })).toEqual([]);
    await expect(decideHeld(db, mod, msg.id, "release")).rejects.toMatchObject({ status: 403 });
    await expect(resolveReport(db, mod, report.id, { action: "dismiss", member: "none" })).rejects.toMatchObject({ status: 403 });
    const [held] = await db.select().from(s.chatMessages).where(eq(s.chatMessages.id, msg.id));
    expect(held.state).toBe("held");
    expect((await db.select().from(s.chatReports).where(eq(s.chatReports.messageId, msg.id))).map(r => r.status)).toEqual(["open", "open", "open"]);
  });

  it("an administrator still needs another reviewer for their own request", async () => {
    const { admin, ask } = await setup();
    const id = await ask(admin, "Morgan");
    await expect(decideRequest(db, admin, id, { action: "approve" })).rejects.toMatchObject({ status: 403 });
    const [request] = await db.select().from(s.chatApplications).where(eq(s.chatApplications.id, id));
    expect(request.status).toBe("pending");
  });

  it("a platform ban suspends administrative access as well as student access", async () => {
    const { admin, domain } = await setup();
    const otherAdmin = await student(db, `second@${domain}`);
    await makeAdmin(db, otherAdmin);
    expect((await staffScope(db, otherAdmin))?.admin).toBe(true);
    await createBan(db, admin, { email: otherAdmin.email, reason: "Policy violation" });
    expect(await staffScope(db, otherAdmin)).toBeNull();
  });

  it("an archived school no longer grants room or moderation access", async () => {
    const { room, admin, admit, school } = await setup();
    const member = await admit("Ana");
    const mod = await admit("Morgan");
    await addModerator(db, admin, room.id, { email: mod.email });
    await updateInstitution(db, admin, school.id, { status: "archived" });
    expect.soft((await roomAccess(db, member, room.id))?.canRead).not.toBe(true);
    expect.soft((await roomAccess(db, mod, room.id))?.canPost).not.toBe(true);
    expect(await staffScope(db, mod)).toBeNull();
  });

  it("an earlier request cannot be approved after its school domain has been removed", async () => {
    const { room, admin, school, ask, domain } = await setup();
    const member = await student(db, `ana@${domain}`);
    const id = await ask(member, "Ana");
    await updateInstitution(db, admin, school.id, { emailDomains: [`new.${domain}`] });
    await expect(decideRequest(db, admin, id, { action: "approve" })).rejects.toThrow();
    expect(await db.select().from(s.chatMemberships).where(eq(s.chatMemberships.roomId, room.id))).toHaveLength(0);
  });

  it("removing a school email domain pauses existing students' access", async () => {
    const { room, admin, admit, school, domain } = await setup();
    const member = await admit("Ana");
    await updateInstitution(db, admin, school.id, { emailDomains: [`new.${domain}`] });
    expect((await roomAccess(db, member, room.id))?.canRead).not.toBe(true);
  });

  it("asking a room to reverify also expires automatic re-entry for members who left", async () => {
    const { admin, room, admit } = await setup();
    const former = await admit("Ana");
    await leaveRoom(db, former, room.id);
    expect((await getRoom(db, former, room.id)).access.canRejoin).toBe(true);
    await requestReverification(db, admin, room.id);
    await expect(rejoinRoom(db, former, room.id)).rejects.toMatchObject({ status: 403 });
    expect((await getRoom(db, former, room.id)).access.canRequest).toBe(true);
  });

  it("the decline cooldown applies to re-verification as well as first-time requests", async () => {
    const { room, admin, admit, ask } = await setup();
    const member = await admit("Ana");
    await requestReverification(db, admin, room.id);
    await decideRequest(db, admin, await ask(member, "Ana"), { action: "reject", reason: "wrong_course" });
    const { access } = await getRoom(db, member, room.id);
    expect.soft(access.canRequest).toBe(false);
    expect.soft(access.reapplyAt).toBeTruthy();
    await expect(requestAccess(db, member, room.id, join(CHAT_RULES_VERSION, "Ana"))).rejects.toMatchObject({ status: 409 });
  });
});

describe("moderation decisions and retention", () => {
  it("a forbidden member sanction cannot partially remove a message or close reports", async () => {
    const { room, admin, admit } = await setup();
    const author = await admit("Morgan");
    const reviewer = await admit("Riley");
    for (const user of [author, reviewer]) await addModerator(db, admin, room.id, { email: user.email });
    const msg = await sendMessage(db, author, room.id, { body: "Office hours", clientId: clientId() });
    await reportMessage(db, await admit("Ana"), room.id, msg.id, { reason: "spam" });
    const [report] = await db.select().from(s.chatReports).where(eq(s.chatReports.messageId, msg.id));
    await expect(resolveReport(db, reviewer, report.id, { action: "remove_message", member: "silence_24h" })).rejects.toMatchObject({ status: 403 });
    const [saved] = await db.select().from(s.chatMessages).where(eq(s.chatMessages.id, msg.id));
    const [pending] = await db.select().from(s.chatReports).where(eq(s.chatReports.id, report.id));
    expect(pending.status).toBe("open");
    expect(saved).toMatchObject({ state: "visible", body: msg.body });
  });

  it("erases the moderator's resolution note with other closed evidence after 180 days", async () => {
    const { room, admin, admit } = await setup();
    const msg = await sendMessage(db, await admit("Ana"), room.id, { body: "Thursday lecture", clientId: clientId() });
    await reportMessage(db, await admit("Ben"), room.id, msg.id, { reason: "spam", note: "Duplicate announcement" });
    const [report] = await db.select().from(s.chatReports).where(eq(s.chatReports.messageId, msg.id));
    await resolveReport(db, admin, report.id, { action: "dismiss", member: "none", note: "Moderator reviewed the message" });
    await chatMaintenance(db, new Date(Date.now() + 181 * 86_400_000));
    const [closed] = await db.select().from(s.chatReports).where(eq(s.chatReports.id, report.id));
    expect(closed).toMatchObject({ messageSnapshot: null, note: null, resolutionNote: null });
  });
});
