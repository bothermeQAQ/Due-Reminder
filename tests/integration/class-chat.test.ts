/**
 * Class chat: who can see a room, asking to join, manual review, messages and their updates, and what
 * students can do about each other. Synthetic accounts and schools on PGlite with the real migrations.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { clientId, day, join, makeAdmin, reload, resetLimits, seedRoom, seedSchool, student } from "../helpers/chat";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { CHAT_RULES_VERSION } from "../../src/server/community/constants";
import { cancelRequest, chatDirectory, chatHome, chatUnreadTotal, courseChat, getRoom, leaveRoom, rejoinRoom, requestAccess, setRoomMuted } from "../../src/server/community/rooms";
import { deleteMessage, listMessages, markRead, messageUpdates, searchMessages, sendMessage } from "../../src/server/community/messages";
import { blockMember, contactModerators, listBlocks, reportMessage, roomMembers, unblock } from "../../src/server/community/safety";
import { decideRequest, listRequests } from "../../src/server/community/review";
import { addModerator } from "../../src/server/community/admin";
import { getSummary } from "../../src/server/services/summary";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => resetLimits(db));

let seq = 0;
/** A school with one open room, an administrator and three students. */
async function setup() {
  const k = ++seq;
  const school = await seedSchool(db, `Example University ${k}`, [`u${k}.example.edu`]);
  const room = await seedRoom(db, school);
  const admin = await student(db, `admin${k}@u${k}.example.edu`);
  await makeAdmin(db, admin);
  const mk = (name: string) => student(db, `${name}${k}@u${k}.example.edu`);
  return { k, school, room, admin, a: await mk("ana"), b: await mk("ben"), c: await mk("cy") };
}

async function admit(user: s.User, roomId: string, name: string, admin: s.User) {
  await requestAccess(db, user, roomId, join(CHAT_RULES_VERSION, name));
  const [app] = await db.select().from(s.chatApplications).where(and(eq(s.chatApplications.roomId, roomId), eq(s.chatApplications.userId, user.id), eq(s.chatApplications.status, "pending")));
  await decideRequest(db, admin, app.id, { action: "approve" });
}

const send = (user: s.User, roomId: string, body: string, extra: { replyToId?: string; clientId?: string } = {}) => sendMessage(db, user, roomId, { body, clientId: extra.clientId ?? clientId(), replyToId: extra.replyToId });

describe("who can see a room", () => {
  it("keeps rooms of other schools invisible, whatever the client sends", async () => {
    const { room } = await setup();
    const other = await seedSchool(db, "Other College", ["other.edu"]);
    await seedRoom(db, other);
    const outsider = await student(db, "dee@other.edu");
    await expect(getRoom(db, outsider, room.id)).rejects.toMatchObject({ status: 404 });
    await expect(requestAccess(db, outsider, room.id, join(CHAT_RULES_VERSION, "Dee"))).rejects.toMatchObject({ status: 404 });
    await expect(listMessages(db, outsider, room.id)).rejects.toMatchObject({ status: 404 });
    expect((await chatDirectory(db, outsider, "DSC")).rooms.map((r) => r.id)).not.toContain(room.id);
    // A look-alike domain is another school.
    const lookalike = await student(db, `eve@evil-u${seq}.example.edu.com`);
    await expect(getRoom(db, lookalike, room.id)).rejects.toMatchObject({ status: 404 });
  });

  it("asks unverified addresses to verify, and keeps demo accounts out", async () => {
    const { k, room } = await setup();
    const unverified = await student(db, `new${k}@u${k}.example.edu`, { verified: false });
    expect((await getRoom(db, unverified, room.id)).access.state).toBe("verify_email");
    await expect(requestAccess(db, unverified, room.id, join(CHAT_RULES_VERSION, "Newbie"))).rejects.toMatchObject({ status: 403, code: "verify_email" });
    expect((await chatHome(db, unverified)).ineligible).toBe("verify_email");
    const demo = await student(db, `demo${k}@demo.local`, { isDemo: true });
    await expect(getRoom(db, demo, room.id)).rejects.toMatchObject({ status: 403 });
    expect((await chatHome(db, demo)).ineligible).toBe("demo");
  });

  it("lists open rooms at the student's school, searchable by code with or without the space", async () => {
    const { school, a } = await setup();
    await seedRoom(db, school, { code: "MATH 20A", title: "Calculus" });
    await seedRoom(db, school, { code: "CSE 11", status: "archived" });
    await seedRoom(db, school, { code: "COGS 108", endsOn: day(-30) });
    const all = await chatDirectory(db, a, "");
    expect(all.rooms.map((r) => r.courseCode).sort()).toEqual(["DSC 190", "MATH 20A"]);
    expect((await chatDirectory(db, a, "dsc190")).rooms.map((r) => r.courseCode)).toEqual(["DSC 190"]);
    expect((await chatDirectory(db, a, "calc")).rooms.map((r) => r.courseCode)).toEqual(["MATH 20A"]);
    expect((await chatDirectory(db, a, "100%_")).rooms).toEqual([]);
  });

  it("matches a student's own course to its room by school, code and term, and links only when asked", async () => {
    const { school, room, a, b } = await setup();
    const [term] = await db.insert(s.terms).values({ userId: a.id, name: "Fall 2026", startDate: day(-40), endDate: day(55) }).returning();
    const [course] = await db.insert(s.courses).values({ userId: a.id, termId: term.id, code: "DSC 190", aliases: ["DSC190_FA26_A00"] }).returning();
    const match = await courseChat(db, a, course.id);
    expect(match.room?.id).toBe(room.id);
    expect(match.room?.state).toBe("none");
    // Another term's offering is another room.
    const [oldTerm] = await db.insert(s.terms).values({ userId: a.id, name: "Fall 2025", startDate: day(-420), endDate: day(-330) }).returning();
    const [oldCourse] = await db.insert(s.courses).values({ userId: a.id, termId: oldTerm.id, code: "DSC 190" }).returning();
    expect((await courseChat(db, a, oldCourse.id)).room).toBeNull();
    // Someone else's course id is not found.
    await expect(courseChat(db, b, course.id)).rejects.toMatchObject({ status: 404 });
    // Sections share a room: the section only helps the reviewer.
    await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana", { section: "A02", courseId: course.id }));
    const [link] = await db.select().from(s.chatCourseLinks).where(eq(s.chatCourseLinks.courseId, course.id));
    expect(link.roomId).toBe(room.id);
    expect((await courseChat(db, a, course.id)).room?.state).toBe("pending");
    void school;
  });
});

describe("asking to join", () => {
  it("runs request, duplicate, cancel, decline, cooldown and approval with a reference and notifications", async () => {
    const { room, admin, a, b } = await setup();
    const asked = await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana", { section: "A01" }));
    expect(asked.access.state).toBe("pending");
    expect(asked.access.request?.reference).toMatch(/^DR-[2-9A-HJ-NP-TV-Z]{4}-[2-9A-HJ-NP-TV-Z]{4}$/);
    expect(asked.me).toBeNull();
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"))).rejects.toMatchObject({ status: 409, code: "already_pending" });
    await expect(listMessages(db, a, room.id)).rejects.toMatchObject({ status: 403 });
    await expect(send(a, room.id, "hello")).rejects.toMatchObject({ status: 403 });
    // Students can't review anyone.
    await expect(listRequests(db, b)).rejects.toMatchObject({ status: 404 });

    expect((await cancelRequest(db, a, room.id)).access.state).toBe("none");
    await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
    const [pending] = await listRequests(db, admin, { roomId: room.id });
    expect(pending.schoolEmail).toBe(a.email);
    expect(pending.history.requests).toBe(2);
    await decideRequest(db, admin, pending.id, { action: "reject", reason: "enrollment_not_confirmed", note: "Not on the roster yet." });
    const declined = await getRoom(db, a, room.id);
    expect(declined.access.state).toBe("rejected");
    expect(declined.access.request?.reason).toBe("Enrollment couldn’t be confirmed.");
    expect(declined.access.request?.note).toBe("Not on the roster yet.");
    expect(declined.access.canRequest).toBe(false);
    expect(declined.access.canContact).toBe(true);
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"))).rejects.toMatchObject({ status: 409, code: "cooldown" });
    await expect(decideRequest(db, admin, pending.id, { action: "approve" })).rejects.toMatchObject({ status: 409, code: "already_decided" });

    // A day later the student can ask again, and is let in.
    await db.update(s.chatApplications).set({ decidedAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(s.chatApplications.id, pending.id));
    expect((await getRoom(db, a, room.id)).access.canRequest).toBe(true);
    await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
    const [again] = await listRequests(db, admin, { roomId: room.id });
    expect(again.history.declines).toBe(1);
    await decideRequest(db, admin, again.id, { action: "approve" });
    const member = await getRoom(db, a, room.id);
    expect(member.access.state).toBe("member");
    expect(member.me?.displayName).toBe("Ana");
    const notes = await db.select().from(s.notifications).where(eq(s.notifications.userId, a.id));
    expect(notes.map((n) => n.title).sort()).toEqual(["Class chat request approved", "Class chat request declined"]);
    expect(notes.every((n) => n.kind === "chat" && n.url === `/chats/${room.id}` && !n.body.includes("Not on the roster"))).toBe(true);
  });

  it("stops asking after three declines until the moderators are contacted", async () => {
    const { room, admin, a } = await setup();
    for (let i = 0; i < 3; i++) {
      await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
      const [p] = await listRequests(db, admin, { roomId: room.id });
      await decideRequest(db, admin, p.id, { action: "reject", reason: "wrong_course" });
      await db.update(s.chatApplications).set({ decidedAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(s.chatApplications.id, p.id));
      await resetLimits(db);
    }
    const r = await getRoom(db, a, room.id);
    expect(r.access.declines).toBe(3);
    expect(r.access.canRequest).toBe(false);
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"))).rejects.toMatchObject({ code: "decline_limit" });
    await contactModerators(db, a, room.id, "I added the class late; my enrollment shows now.");
    const [contact] = await db.select().from(s.chatReports).where(eq(s.chatReports.reporterId, a.id));
    expect(contact.kind).toBe("contact");
  });

  it("checks display names, the rules version and the section", async () => {
    const { room, admin, a, b } = await setup();
    await expect(requestAccess(db, a, room.id, join("old-rules", "Ana"))).rejects.toMatchObject({ code: "rules_changed" });
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Prof. Smith"))).rejects.toMatchObject({ code: "display_name" });
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Admin"))).rejects.toMatchObject({ code: "display_name" });
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "call 858 555 0100"))).rejects.toMatchObject({ code: "display_name" });
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana", { section: "<script>" }))).rejects.toMatchObject({ code: "section" });
    await admit(a, room.id, "Ana Li", admin);
    // Names are unique in a room, ignoring case, and a waiting request reserves its name.
    await expect(requestAccess(db, b, room.id, join(CHAT_RULES_VERSION, "ana li"))).rejects.toMatchObject({ code: "name_taken" });
    await requestAccess(db, b, room.id, join(CHAT_RULES_VERSION, "小明 Chen"));
    expect((await getRoom(db, b, room.id)).access.request?.displayName).toBe("小明 Chen");
  });

  it("lets a student who left come back without review while still verified, and not after removal", async () => {
    const { room, admin, a, c } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(c, room.id, "Cy", admin);
    await addModerator(db, admin, room.id, { email: c.email });
    const left = await leaveRoom(db, a, room.id);
    expect(left.access.state).toBe("left");
    expect(left.access.canRejoin).toBe(true);
    await expect(listMessages(db, a, room.id)).rejects.toMatchObject({ status: 403 });
    await expect(requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"))).rejects.toMatchObject({ code: "can_rejoin" });
    expect((await rejoinRoom(db, a, room.id)).access.state).toBe("member");
    const memberId = (await getRoom(db, a, room.id)).me!.id;
    const { moderateMember } = await import("../../src/server/community/review");
    await moderateMember(db, c, room.id, memberId, { type: "remove", reason: "Not in this course" });
    const removed = await getRoom(db, a, room.id);
    expect(removed.access.state).toBe("removed");
    expect(removed.access.canRejoin).toBe(false);
    expect(removed.access.canRequest).toBe(false);
    await expect(rejoinRoom(db, a, room.id)).rejects.toMatchObject({ status: 403 });
    const notes = await db.select().from(s.notifications).where(eq(s.notifications.userId, a.id));
    expect(notes.some((n) => n.title === "Removed from class chat")).toBe(true);
  });
});

describe("messages", () => {
  it("sends once per key, numbers messages in order and returns changes to pollers", async () => {
    const { room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    const key = clientId();
    const first = await send(a, room.id, "  Can someone explain Question 3?  ", { clientId: key });
    expect(first.body).toBe("Can someone explain Question 3?");
    expect(first.author).toMatchObject({ name: "Ana", self: true });
    const retry = await send(a, room.id, "Can someone explain Question 3?", { clientId: key });
    expect(retry.id).toBe(first.id);
    await expect(send(a, room.id, "Can someone explain Question 3?")).rejects.toMatchObject({ status: 409, code: "duplicate" });
    // Concurrent sends get distinct, increasing numbers.
    const many = await Promise.all(["one", "two", "three"].map((t) => send(b, room.id, `Reply ${t}`)));
    expect(new Set(many.map((m) => m.seq)).size).toBe(3);
    const page = await listMessages(db, b, room.id);
    expect(page.messages.map((m) => m.seq)).toEqual([...page.messages.map((m) => m.seq)].sort((x, y) => x - y));
    expect(page.messages[0].author?.self).toBe(false);
    expect(page.messages[0].clientId).toBeNull();
    const reply = await send(b, room.id, "Look at lecture 4", { replyToId: first.id });
    expect(reply.replyTo).toMatchObject({ id: first.id, name: "Ana", excerpt: "Can someone explain Question 3?", available: true });

    const updates = await messageUpdates(db, a, room.id, first.seq);
    expect(updates.messages.map((m) => m.body).sort()).toEqual(["Look at lecture 4", "Reply one", "Reply three", "Reply two"]);
    expect(updates.lastEventSeq).toBe(reply.seq);
    expect((await messageUpdates(db, a, room.id, 99_999)).reset).toBe(true);

    // Deleting leaves a tombstone for open chats, and drops out of history.
    await deleteMessage(db, a, room.id, first.id);
    const after = await messageUpdates(db, b, room.id, updates.lastEventSeq);
    expect(after.messages).toEqual([expect.objectContaining({ id: first.id, state: "deleted", body: "", author: null })]);
    expect((await listMessages(db, b, room.id)).messages.map((m) => m.id)).not.toContain(first.id);
    const [stored] = await db.select().from(s.chatMessages).where(eq(s.chatMessages.id, first.id));
    expect(stored.body).toBe("");
    expect((await listMessages(db, b, room.id)).messages.find((m) => m.id === reply.id)?.replyTo).toMatchObject({ available: false, excerpt: null });
    const mine = await send(a, room.id, "mine");
    await expect(deleteMessage(db, b, room.id, mine.id)).rejects.toMatchObject({ status: 403 });
  });

  it("pages back through history", async () => {
    const { room, admin, a } = await setup();
    await admit(a, room.id, "Ana", admin);
    for (let i = 0; i < 7; i++) await send(a, room.id, `Message ${i}`);
    const latest = await listMessages(db, a, room.id, { limit: 3 });
    expect(latest.messages.map((m) => m.body)).toEqual(["Message 4", "Message 5", "Message 6"]);
    expect(latest.hasMore).toBe(true);
    const older = await listMessages(db, a, room.id, { limit: 3, before: latest.messages[0].seq });
    expect(older.messages.map((m) => m.body)).toEqual(["Message 1", "Message 2", "Message 3"]);
    const oldest = await listMessages(db, a, room.id, { limit: 3, before: older.messages[0].seq });
    expect(oldest.messages.map((m) => m.body)).toEqual(["Message 0"]);
    expect(oldest.hasMore).toBe(false);
    expect((await searchMessages(db, a, room.id, "message 5")).messages.map((m) => m.body)).toEqual(["Message 5"]);
    expect((await searchMessages(db, a, room.id, "%")).messages).toEqual([]);
  });

  it("blocks cheating offers and private links, holds borderline messages for moderators, and lets study talk through", async () => {
    const { room, admin, a, b, c } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    await admit(c, room.id, "Cy", admin);
    await addModerator(db, admin, room.id, { email: c.email });
    await expect(send(a, room.id, "I'll do your homework for $50, DM me")).rejects.toMatchObject({ status: 422, code: "blocked_cheating" });
    await expect(send(a, room.id, "my feed https://canvas.example.edu/feeds/calendars/user_abcdefgh12345678.ics")).rejects.toMatchObject({ code: "blocked_private_link" });
    for (const ok of ["Can someone explain Question 3?", "Is the midterm open book?", "第三题怎么做？", "Office hours moved to 3pm https://example.edu/oh"]) {
      expect((await send(a, room.id, ok)).state).toBe("visible");
    }
    const held = await send(a, room.id, "Text me at 858-555-0100 to study");
    expect(held.state).toBe("held");
    expect(held.held).toBe("review");
    expect((await listMessages(db, b, room.id)).messages.map((m) => m.id)).not.toContain(held.id);
    const modView = (await listMessages(db, c, room.id)).messages.find((m) => m.id === held.id);
    expect(modView?.held).toBe("Phone number");
    const { decideHeld } = await import("../../src/server/community/review");
    const before = (await listMessages(db, b, room.id)).lastEventSeq;
    await decideHeld(db, c, held.id, "release");
    const seen = await messageUpdates(db, b, room.id, before);
    expect(seen.messages).toEqual([expect.objectContaining({ id: held.id, state: "visible" })]);
  });

  it("tracks unread per student, skips muted chats in the total and clears on read", async () => {
    const { room, admin, a, b } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    await send(a, room.id, "first");
    const last = await send(a, room.id, "second");
    expect(await chatUnreadTotal(db, b)).toBe(2);
    expect(await chatUnreadTotal(db, a)).toBe(0);
    expect((await chatHome(db, b)).rooms[0]).toMatchObject({ id: room.id, unread: 2, state: "member" });
    expect((await getSummary(db, b)).chatUnread).toBe(2);
    await setRoomMuted(db, b, room.id, true);
    expect(await chatUnreadTotal(db, b)).toBe(0);
    expect((await chatHome(db, b)).rooms[0]).toMatchObject({ unread: 2, muted: true });
    await setRoomMuted(db, b, room.id, false);
    await markRead(db, b, room.id, last.seq + 50);
    expect(await chatUnreadTotal(db, b)).toBe(0);
    expect((await getRoom(db, b, room.id)).me?.lastReadSeq).toBe(last.seq);
  });

  it("pauses posting while silenced and when the term is over, without hiding history", async () => {
    const { room, admin, a, c } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(c, room.id, "Cy", admin);
    await addModerator(db, admin, room.id, { email: c.email });
    const { moderateMember } = await import("../../src/server/community/review");
    const me = (await getRoom(db, a, room.id)).me!;
    await moderateMember(db, c, room.id, me.id, { type: "silence", hours: 24 });
    const silenced = await getRoom(db, a, room.id);
    expect(silenced.access.canRead).toBe(true);
    expect(silenced.access.canPost).toBe(false);
    expect(silenced.access.silencedUntil).not.toBeNull();
    await expect(send(a, room.id, "hello")).rejects.toMatchObject({ code: "silenced" });
    await moderateMember(db, c, room.id, me.id, { type: "unsilence" });
    await send(a, room.id, "hello again");
    // Moderators can't silence each other or themselves.
    await expect(moderateMember(db, c, room.id, (await getRoom(db, c, room.id)).me!.id, { type: "silence", hours: 1 })).rejects.toMatchObject({ status: 403 });

    // A week after the last day the room is read-only; members still read it.
    await db.update(s.chatRooms).set({ endsOn: day(-8) }).where(eq(s.chatRooms.id, room.id));
    const ended = await getRoom(db, a, room.id);
    expect(ended.phase).toBe("ended");
    expect(ended.access.canRead).toBe(true);
    expect(ended.access.canPost).toBe(false);
    await expect(send(a, room.id, "after")).rejects.toMatchObject({ code: "read_only" });
    expect((await listMessages(db, a, room.id)).messages.length).toBeGreaterThan(0);
    await db.update(s.chatRooms).set({ status: "archived" }).where(eq(s.chatRooms.id, room.id));
    await expect(listMessages(db, a, room.id)).rejects.toMatchObject({ status: 403 });
    expect((await getRoom(db, a, room.id)).access.state).toBe("archived");
  });

  it("suspends access when the school address changes", async () => {
    const { k, room, admin, a } = await setup();
    await admit(a, room.id, "Ana", admin);
    await db.update(s.users).set({ email: `ana.new${k}@u${k}.example.edu` }).where(eq(s.users.id, a.id));
    const moved = await reload(db, a);
    const r = await getRoom(db, moved, room.id);
    expect(r.access.state).toBe("email_changed");
    expect(r.access.canRead).toBe(false);
    expect(r.access.canRequest).toBe(true);
    await expect(listMessages(db, moved, room.id)).rejects.toMatchObject({ status: 403 });
    await requestAccess(db, moved, room.id, join(CHAT_RULES_VERSION, "Ana"));
    const [p] = await listRequests(db, admin, { roomId: room.id });
    expect(p.schoolEmail).toBe(moved.email);
    await decideRequest(db, admin, p.id, { action: "approve" });
    expect((await getRoom(db, moved, room.id)).access.state).toBe("member");
  });
});

describe("reports and blocks", () => {
  it("hides a blocked student's messages from the blocker only, everywhere, and unblocks", async () => {
    const { room, admin, a, b, c } = await setup();
    await admit(a, room.id, "Ana", admin);
    await admit(b, room.id, "Ben", admin);
    await admit(c, room.id, "Cy", admin);
    const m = await send(a, room.id, "hello from Ana");
    await blockMember(db, b, room.id, m.author!.memberId);
    expect((await listMessages(db, b, room.id)).messages.map((x) => x.id)).not.toContain(m.id);
    expect((await listMessages(db, c, room.id)).messages.map((x) => x.id)).toContain(m.id);
    expect(await chatUnreadTotal(db, b)).toBe(0);
    expect((await roomMembers(db, b, room.id)).members.find((x) => x.name === "Ana")?.blocked).toBe(true);
    const blocks = await listBlocks(db, b);
    expect(blocks).toEqual([expect.objectContaining({ name: "Ana" })]);
    await expect(blockMember(db, b, room.id, (await getRoom(db, b, room.id)).me!.id)).rejects.toMatchObject({ status: 400 });
    await unblock(db, b, blocks[0].id);
    expect((await listMessages(db, b, room.id)).messages.map((x) => x.id)).toContain(m.id);
    // Member lists show names and roles, never addresses.
    expect(JSON.stringify(await roomMembers(db, b, room.id))).not.toContain("@");
  });

  it("holds a message after three members report it and keeps the reported text for moderators", async () => {
    const { k, room, admin, a, b, c } = await setup();
    const d = await student(db, `dee${k}@u${k}.example.edu`);
    for (const [u, name] of [[a, "Ana"], [b, "Ben"], [c, "Cy"], [d, "Dee"]] as const) await admit(u, room.id, name, admin);
    const m = await send(a, room.id, "buy my notes, cheap");
    await reportMessage(db, b, room.id, m.id, { reason: "spam" });
    await reportMessage(db, b, room.id, m.id, { reason: "spam" });
    await reportMessage(db, c, room.id, m.id, { reason: "cheating", note: "selling notes" });
    expect((await listMessages(db, d, room.id)).messages.map((x) => x.id)).toContain(m.id);
    await reportMessage(db, d, room.id, m.id, { reason: "spam", block: true });
    expect((await listMessages(db, c, room.id)).messages.map((x) => x.id)).not.toContain(m.id);
    const reports = await db.select().from(s.chatReports).where(eq(s.chatReports.messageId, m.id));
    expect(reports).toHaveLength(3);
    expect(reports.every((r) => r.messageSnapshot === "buy my notes, cheap" && r.subjectName === "Ana")).toBe(true);
    await expect(reportMessage(db, a, room.id, m.id, { reason: "spam" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("summary for reviewers", () => {
  it("counts the queue for staff only", async () => {
    const { room, admin, a } = await setup();
    await requestAccess(db, a, room.id, join(CHAT_RULES_VERSION, "Ana"));
    expect((await getSummary(db, a)).staffQueue).toBeNull();
    expect((await getSummary(db, admin)).staffQueue).toBeGreaterThanOrEqual(1);
  });
});
