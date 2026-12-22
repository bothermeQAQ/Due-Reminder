/**
 * Lectures, meetings and other calendar events, from the feed to what the student copies: their type,
 * start and end, cancellations across re-syncs, and identity by the entry's own id.
 */
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseIcs } from "../../src/server/adapters/canvas-ics";
import { extractFromEmail, parseRawEmail } from "../../src/server/adapters/email";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { findMissing, ingestCandidates } from "../../src/server/engine/ingest";
import { generateReminders } from "../../src/server/notifications/scheduler";
import { buildCalendar } from "../../src/server/services/calendar-export";
import { createBatch, getBatch, routeCandidates } from "../../src/server/services/imports";
import { bulkUpdate, loadTaskDTOs, updateTask } from "../../src/server/services/tasks";
import { promptForAI } from "../../src/lib/copy-for-ai";
import { isEvent, isOverdue } from "../../src/lib/task-rules";
import { dueParts } from "../../src/lib/tasks";
import { createTestDb, createUser } from "../helpers/db";

const LA = "America/Los_Angeles";
const now = new Date("2027-01-10T20:00:00Z");
const feed = readFileSync("tests/fixtures/calendar-events.ics", "utf8");
const parse = (text = feed) => parseIcs(text, { timezone: LA, now, includeAllEvents: true });

let db: DB;
let close: () => Promise<void>;
let user: s.User;
beforeAll(async () => {
  const t = await createTestDb();
  db = t.db;
  close = t.close;
});
afterAll(() => close());
beforeEach(async () => {
  user = await createUser(db);
});

const sync = (text = feed, notify = false) => ingestCandidates(db, user.id, parse(text).candidates, { notify });
const all = () => db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
const byTitle = async (title: string) => (await all()).filter((t) => t.title === title);
/** One entry of the feed with a line changed. */
const edit = (uid: string, from: string | RegExp, to: string) =>
  feed.replace(new RegExp(`BEGIN:VEVENT\\r?\\nUID:${uid}[\\s\\S]*?END:VEVENT`), (block) => {
    const next = block.replace(from, to);
    expect(next).not.toBe(block);
    return next;
  });
const cancel = (uid: string) => edit(uid, "END:VEVENT", "STATUS:CANCELLED\nEND:VEVENT");

describe("reading calendar entries", () => {
  const read = (title: string) => parse().candidates.filter((c) => c.title === title);

  it("keeps an event's start and end and never makes it due at its end", () => {
    for (const c of read("Lecture")) {
      expect(c).toMatchObject({ type: "other", startAt: "2027-01-12T17:30:00Z", dueAt: "2027-01-12T17:30:00Z", endAt: "2027-01-12T18:50:00Z" });
      expect(c.evidence).toBe("Lecture — Tue Jan 12, 2027 9:30 AM PST – 10:50 AM PST");
    }
    expect(read("Project 2 team meeting")[0]).toMatchObject({ type: "other", startAt: "2027-01-13T07:30:00Z", endAt: "2027-01-13T08:30:00Z" });
  });

  it("invents no end time, no time for an all-day event, and ends it on its last day", () => {
    expect(read("Guest talk")[0]).toMatchObject({ startAt: "2027-01-14T20:00:00Z", endAt: null, allDay: false });
    expect(read("Hackathon")[0]).toMatchObject({ allDay: true, startAt: "2027-01-16T07:59:00Z", endAt: "2027-01-18T07:59:00Z" });
  });

  it("keeps work that is due a deadline", () => {
    expect(read("Project proposal due")[0]).toMatchObject({ type: "project", allDay: true, startAt: null, endAt: null, dueAt: "2027-01-21T07:59:00Z" });
    expect(read("Homework 3")[0]).toMatchObject({ type: "homework", startAt: null, endAt: null, dueAt: "2027-01-22T01:00:00Z" });
  });

  it("knows a moved meeting by its place in the series", () => {
    const moved = read("Lab section (moved)")[0];
    expect(moved).toMatchObject({ externalId: "section@example.edu::2027-01-25T22:00:00Z", startAt: "2027-01-26T23:00:00Z" });
    expect(moved.previousExternalIds).toEqual(["section@example.edu::2027-01-26T23:00:00Z"]);
  });
});

describe("events as tasks", () => {
  it("adds each entry once, by its id, and nothing that was cancelled", async () => {
    await sync();
    await sync();
    expect(await byTitle("Lecture")).toHaveLength(2);
    expect(await byTitle("Review lecture")).toEqual([]);
    expect((await byTitle("Lab section")).map((t) => t.startAt!.toISOString()).sort()).toEqual(["2027-01-11T22:00:00.000Z", "2027-02-01T22:00:00.000Z"]);
  });

  it("shows, reminds, exports and copies them as events", async () => {
    await sync();
    const lecture = (await loadTaskDTOs(db, user.id)).find((t) => t.title === "Lecture")!;
    expect(isEvent(lecture)).toBe(true);
    expect(isOverdue(lecture, Date.parse("2027-01-12T20:00:00Z"))).toBe(false);
    expect(dueParts(lecture, LA, now.getTime())).toMatchObject({ day: "Tuesday", time: "9:30–10:50 AM" });
    await generateReminders(db, new Date("2027-01-12T16:35:00Z"));
    const sent = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, user.id), eq(s.notifications.taskId, lecture.id)));
    expect(sent.map((n) => n.title)).toEqual(["Starts in 55 min: Lecture"]);
    await generateReminders(db, new Date("2027-01-12T20:00:00Z"));
    expect(await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, lecture.id), eq(s.notifications.kind, "overdue")))).toEqual([]);
    const ics = await buildCalendar(db, user.id, now);
    expect(ics).toContain("DTSTART:20270112T173000Z\r\nDTEND:20270112T185000Z");
    const text = promptForAI(await loadTaskDTOs(db, user.id), { kind: "range", from: "2027-01-11", to: "2027-01-17" }, LA, now.getTime())!.text;
    expect(text).toContain('"Project 2 team meeting" | Meeting: Tue 2027-01-12 23:30 – Wed 2027-01-13 00:30');
    expect(text).toContain('"Hackathon" | Event: Fri 2027-01-15 – Sun 2027-01-17, no time given');
    expect(text).not.toMatch(/Review lecture|Due:/);
  });

  it("follows a changed end, and keeps one the student set", async () => {
    await sync();
    const longer = edit("lecture-a@example.edu", "T105000", "T112000");
    await sync(longer);
    const ends = async () => (await byTitle("Lecture")).map((t) => t.endAt!.toISOString()).sort();
    expect(await ends()).toEqual(["2027-01-12T18:50:00.000Z", "2027-01-12T19:20:00.000Z"]);
    const t = (await byTitle("Lecture")).find((x) => x.endAt!.toISOString().includes("18:50"))!;
    await updateTask(db, user.id, t.id, { endAt: "2027-01-12T18:00:00Z" });
    await sync(longer);
    expect(await ends()).toEqual(["2027-01-12T18:00:00.000Z", "2027-01-12T19:20:00.000Z"]);
  });

  it("moves with its start when the student changes the date, and stays there", async () => {
    await sync();
    const [t] = await byTitle("Guest talk");
    await updateTask(db, user.id, t.id, { dueAt: "2027-01-15T20:00:00Z" });
    await sync();
    const [after] = await byTitle("Guest talk");
    expect(after.startAt).toEqual(after.dueAt);
    expect(after.startAt!.toISOString()).toBe("2027-01-15T20:00:00.000Z");
  });

  it("rereads an event stored as due at its end without calling it moved", async () => {
    await sync();
    const [t] = await byTitle("Lecture");
    // As earlier versions stored it.
    await db.update(s.tasks).set({ dueAt: t.endAt }).where(eq(s.tasks.id, t.id));
    await db.update(s.taskSources).set({ observedDueAt: t.endAt, evidenceLocation: { uid: "x" } }).where(eq(s.taskSources.taskId, t.id));
    await sync(feed, true);
    const after = (await byTitle("Lecture")).find((x) => x.id === t.id)!;
    expect(after.dueAt).toEqual(t.startAt);
    expect((await loadTaskDTOs(db, user.id)).find((x) => x.id === t.id)!.recentChange).toBeNull();
    expect(await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, t.id), eq(s.notifications.kind, "change")))).toEqual([]);
  });
});

describe("cancelled entries", () => {
  const states = async (title: string) => (await byTitle(title)).map((t) => t.lifecycle).sort();

  it("cancels that entry only, and brings it back when the calendar does", async () => {
    await sync();
    await sync(cancel("lecture-a@example.edu"));
    expect(await states("Lecture")).toEqual(["active", "cancelled"]);
    await sync(cancel("lecture-a@example.edu"));
    expect(await states("Lecture")).toEqual(["active", "cancelled"]);
    await sync();
    expect(await states("Lecture")).toEqual(["active", "active"]);
  });

  it("does not overrule the student on the next sync", async () => {
    await sync();
    const gone = cancel("talk@example.edu");
    await sync(gone);
    const [t] = await byTitle("Guest talk");
    await bulkUpdate(db, user.id, { ids: [t.id], action: "activate" });
    await sync(gone);
    expect(await states("Guest talk")).toEqual(["active"]);
    await bulkUpdate(db, user.id, { ids: [t.id], action: "cancel" });
    await sync();
    expect(await states("Guest talk")).toEqual(["cancelled"]);
  });

  it("asks before cancelling an event the student edited", async () => {
    await sync();
    const [t] = await byTitle("Guest talk");
    await updateTask(db, user.id, t.id, { title: "Talk with Prof" });
    const gone = cancel("talk@example.edu");
    await sync(gone);
    const pending = () => db.select().from(s.taskConflicts).where(and(eq(s.taskConflicts.taskId, t.id), eq(s.taskConflicts.status, "pending")));
    expect(await pending()).toHaveLength(1);
    expect(await states("Talk with Prof")).toEqual(["active"]);
    await sync();
    expect(await pending()).toEqual([]);
  });

  it("cancels by id from another message, never by name", async () => {
    await sync();
    const invite = (uid: string) => parseIcs(["BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:CANCEL", "BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20270105T000000Z", "DTSTART:20270112T173000Z", "DTEND:20270112T185000Z", "SUMMARY:Lecture", "END:VEVENT", "END:VCALENDAR"].join("\r\n"), { timezone: LA, now, sourceType: "email_file", includeAllEvents: true })
      .candidates.map((c) => ({ ...c, externalId: `eml:9:ics:${c.externalId}` }));
    await ingestCandidates(db, user.id, invite("someone-else@example.edu"));
    expect(await states("Lecture")).toEqual(["active", "active"]);
    await ingestCandidates(db, user.id, invite("lecture-b@example.edu"));
    expect(await states("Lecture")).toEqual(["active", "cancelled"]);
  });

  it("leaves nothing in Review, and no course, for an entry that was never added", async () => {
    const dropped = parse().candidates.filter((c) => c.title === "Review lecture").map((c) => ({ ...c, course: { code: "NEW 1" } }));
    expect(dropped).toHaveLength(1);
    expect(await routeCandidates(db, user.id, dropped, { sourceType: "canvas_ics", label: "Feed" })).toMatchObject({ created: 0, review: 0 });
    const batch = await createBatch(db, user.id, { sourceType: "canvas_ics", label: "File", candidates: dropped });
    expect((await getBatch(db, user.id, batch)).items).toEqual([]);
    expect(await db.select().from(s.courses).where(eq(s.courses.userId, user.id))).toEqual([]);
  });
});

describe("cancellations that give only the entry's id", () => {
  const states = async (title: string) => (await byTitle(title)).map((t) => t.lifecycle).sort();
  const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "DTSTAMP:20270105T000000Z", "SEQUENCE:2", "ORGANIZER:mailto:demo@example.org", "END:VEVENT"];
  const file = (method: string, ...events: string[][]) => ["BEGIN:VCALENDAR", "VERSION:2.0", `METHOD:${method}`, ...events.flat(), "END:VCALENDAR", ""].join("\r\n");
  const cancelFile = (...lines: string[]) => file("CANCEL", vevent(...lines));
  const read = (text: string, includeAllEvents?: boolean) => parseIcs(text, { timezone: LA, now, includeAllEvents });
  const receive = (text: string, includeAllEvents?: boolean) => routeCandidates(db, user.id, read(text, includeAllEvents).candidates, { sourceType: "canvas_ics", label: "File" });
  const canvas = (uid: string, title: string, url = "") => file("PUBLISH", vevent(`UID:${uid}`, `SUMMARY:${title}`, "DTSTART:20270115T080000Z", ...(url ? [`URL:${url}`] : [])));
  const url = (host: string) => `https://${host}/calendar?include_contexts=course_7#assignment_123`;

  // As reported: a CRLF file with neither SUMMARY nor DTSTART, or a SUMMARY alone.
  const reported = ["BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:CANCEL", "BEGIN:VEVENT", "UID:event-assignment-123", "DTSTAMP:20270105T000000Z", "SEQUENCE:2", "ORGANIZER:mailto:demo@example.org", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const titled = reported.replace("SEQUENCE:2", "SEQUENCE:2\r\nSUMMARY:Lecture");

  it.each([["no title or time", reported], ["a title and no time", titled]])("reads one with %s, with or without all events, and makes up neither", (_, text) => {
    for (const all of [true, undefined]) {
      const r = parseIcs(text, { timezone: "UTC", includeAllEvents: all });
      expect(r.warnings).toEqual([]);
      expect(r.candidates).toHaveLength(1);
      expect(r.candidates[0]).toMatchObject({ externalId: "event-assignment-123", intent: "cancellation", dueAt: null, startAt: null, endAt: null, dateStatus: "tbd" });
      expect(r.candidates[0].evidence).toBe(text === titled ? "Cancelled: Lecture" : "Cancelled");
    }
  });

  it.each([true, undefined])("cancels the task and stops copying it (all events: %s)", async (all) => {
    await receive(canvas("event-assignment-123", "Homework 9"), all);
    const [before] = await byTitle("Homework 9");
    const copied = async () => promptForAI(await loadTaskDTOs(db, user.id), { kind: "range", from: "2027-01-11", to: "2027-01-17" }, LA, now.getTime())?.text ?? "";
    expect(await copied()).toContain("Homework 9");
    for (let i = 0; i < 2; i++) {
      await receive(reported, all);
      const [after] = await byTitle("Homework 9");
      expect(after).toMatchObject({ id: before.id, lifecycle: "cancelled", dueAt: before.dueAt });
      expect(await copied()).not.toContain("Homework 9");
    }
    const [source] = await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, before.id));
    expect(source).toMatchObject({ observedTitle: "Homework 9", observedDueAt: before.dueAt });
    expect(await db.select().from(s.taskChanges).where(and(eq(s.taskChanges.taskId, before.id), eq(s.taskChanges.field, "lifecycle")))).toHaveLength(1);
    // Put back on, on another day: the change isn't lost.
    await receive(canvas("event-assignment-123", "Homework 9").replace("20270115T080000Z", "20270116T080000Z"), all);
    expect((await byTitle("Homework 9"))[0]).toMatchObject({ lifecycle: "active", dueAt: new Date("2027-01-16T08:00:00Z") });
  });

  it("adds no task, course or review for an id the student doesn't have, whatever its name", async () => {
    await sync();
    const before = (await all()).length;
    for (const text of [reported, titled, cancelFile("UID:nobody@example.edu", "SUMMARY:Lecture [NEW 1]")])
      for (const any of [true, undefined]) expect(await receive(text, any)).toMatchObject({ applied: 0, created: 0, review: 0, batchId: null });
    expect(await all()).toHaveLength(before);
    expect(await states("Lecture")).toEqual(["active", "active"]);
    expect(await db.select().from(s.courses).where(and(eq(s.courses.userId, user.id), eq(s.courses.code, "NEW 1")))).toEqual([]);
  });

  it("asks before cancelling one the student edited, and keeps a completion", async () => {
    await sync();
    const [talk] = await byTitle("Guest talk");
    await updateTask(db, user.id, talk.id, { dueAt: "2027-01-15T20:00:00Z" });
    await receive(cancelFile("UID:talk@example.edu"));
    expect((await byTitle("Guest talk"))[0]).toMatchObject({ lifecycle: "active", dueAt: new Date("2027-01-15T20:00:00Z") });
    expect(await db.select().from(s.taskConflicts).where(and(eq(s.taskConflicts.taskId, talk.id), eq(s.taskConflicts.status, "pending")))).toHaveLength(1);
    const [lecture] = await byTitle("Lecture");
    await updateTask(db, user.id, lecture.id, { status: "done" });
    const [{ uid }] = (await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, lecture.id))).map((x) => x.evidenceLocation as { uid: string });
    await receive(cancelFile(`UID:${uid}`));
    expect((await all()).find((t) => t.id === lecture.id)).toMatchObject({ status: "done", lifecycle: "cancelled" });
  });

  it("cancels one meeting of a series by its place alone, or that one and the later ones", async () => {
    await sync();
    const section = async () => Object.fromEntries((await all()).filter((t) => t.title.startsWith("Lab section")).map((t) => [t.startAt!.toISOString().slice(0, 10), t.lifecycle]));
    await receive(cancelFile("UID:section@example.edu", "RECURRENCE-ID:20270111T220000Z"));
    expect(await section()).toEqual({ "2027-01-11": "cancelled", "2027-01-26": "active", "2027-02-01": "active" });
    await receive(cancelFile("UID:section@example.edu", "RECURRENCE-ID;RANGE=THISANDFUTURE:20270125T220000Z"));
    expect(await section()).toEqual({ "2027-01-11": "cancelled", "2027-01-26": "cancelled", "2027-02-01": "cancelled" });
  });

  it("cancels a whole series by its id, asks about an edited meeting, and brings it back", async () => {
    await sync();
    const mine = (await byTitle("Lab section"))[0];
    await updateTask(db, user.id, mine.id, { title: "My section" });
    for (let i = 0; i < 2; i++) await receive(cancelFile("UID:section@example.edu"));
    expect([await states("Lab section"), await states("Lab section (moved)"), await states("My section")]).toEqual([["cancelled"], ["cancelled"], ["active"]]);
    expect(await db.select().from(s.taskConflicts).where(and(eq(s.taskConflicts.userId, user.id), eq(s.taskConflicts.status, "pending")))).toHaveLength(1);
    expect(await states("Lecture")).toEqual(["active", "active"]);
    await sync();
    expect([await states("Lab section"), await states("Lab section (moved)"), await states("My section")]).toEqual([["active"], ["active"], ["active"]]);
    expect(await db.select().from(s.taskConflicts).where(and(eq(s.taskConflicts.userId, user.id), eq(s.taskConflicts.status, "pending")))).toEqual([]);
  });

  it("reads the rest of a file with entries that can't be read, and doesn't report those as removed", async () => {
    const [integration] = await db.insert(s.integrations).values({ userId: user.id, kind: "canvas_ics", label: "Feed", status: "connected" }).returning();
    await ingestCandidates(db, user.id, parse().candidates, { integrationId: integration.id });
    const broken = file("PUBLISH",
      vevent("UID:talk@example.edu", "SUMMARY:Guest talk"),
      vevent("UID:odd@example.edu", "SUMMARY:Odd", "DTSTART:soon"),
      vevent("UID:section@example.edu", "STATUS:CANCELLED"),
      vevent("UID:new-series@example.edu", "SUMMARY:Seminar", "DTSTART:20270112T200000Z", "RRULE:FREQ=WEEKLY;COUNT=3"),
      vevent("UID:new-series@example.edu", "RECURRENCE-ID:20270119T200000Z", "STATUS:CANCELLED"),
      vevent("UID:new-series@example.edu", "RECURRENCE-ID:20270126T200000Z", "SUMMARY:Seminar B"),
      // Another entry at the time of the cancelled seminar.
      vevent("UID:other-series@example.edu", "SUMMARY:Office hours", "DTSTART:20270112T200000Z", "RRULE:FREQ=WEEKLY;COUNT=2"),
      vevent("UID:last@example.edu", "SUMMARY:Last", "DTSTART:20270113T200000Z"));
    const r = parse(broken);
    expect(r.warnings).toEqual(["3 calendar event(s) skipped because they couldn't be read."]);
    expect(r.candidates.filter((c) => c.intent !== "cancellation").map((c) => c.externalId).sort()).toEqual([
      "last@example.edu", "new-series@example.edu::2027-01-12T20:00:00Z", "new-series@example.edu::2027-01-26T20:00:00Z",
      "other-series@example.edu::2027-01-12T20:00:00Z", "other-series@example.edu::2027-01-19T20:00:00Z",
    ]);
    await ingestCandidates(db, user.id, r.candidates, { integrationId: integration.id });
    const { missing } = await findMissing(db, user.id, { integrationId: integration.id, sourceType: "canvas_ics", seenExternalIds: r.snapshotIds!, seenUids: r.snapshotUids });
    expect(missing.filter((m) => /^(talk|section|new-series)@/.test(m.externalId))).toEqual([]);
    expect(missing.map((m) => m.externalId)).toContain("lecture-a@example.edu");
    expect(await states("Guest talk")).toEqual(["active"]);
    expect(await states("Lab section")).toEqual(["cancelled", "cancelled"]);
  });

  it("cancels by an emailed file with only the id", async () => {
    await sync();
    const mail = (uid: string) => ["From: Demo <demo@example.org>", "To: me@example.edu", "Subject: Lecture cancelled", `Message-ID: <${uid}>`, "Date: Tue, 05 Jan 2027 00:00:00 +0000", "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b"', "", "--b", "Content-Type: text/plain", "", "See attached.", "--b", 'Content-Type: text/calendar; method=CANCEL; name="invite.ics"', 'Content-Disposition: attachment; filename="invite.ics"', "", cancelFile(`UID:${uid}`), "--b--", ""].join("\r\n");
    for (const uid of ["nobody@example.edu", "lecture-b@example.edu", "section@example.edu"]) {
      const e = await parseRawEmail(Buffer.from(mail(uid)));
      const { candidates } = extractFromEmail(e, { sourceType: "email_file", messageKey: `eml:${uid}`, timezone: LA, term: null });
      const cancelled = candidates.filter((c) => c.evidenceLocation?.uid);
      expect(cancelled).toHaveLength(1);
      await routeCandidates(db, user.id, cancelled, { sourceType: "email_file", label: "Email" });
      expect(await states("Lecture")).toEqual(["active", uid.startsWith("nobody") ? "active" : "cancelled"]);
    }
    expect(await states("Lab section")).toEqual(["cancelled", "cancelled"]);
  });

  it("doesn't take one school's Canvas number for another's", async () => {
    const connect = async (host: string) => {
      const [i] = await db.insert(s.integrations).values({ userId: user.id, kind: "canvas_ics", label: host, status: "connected" }).returning();
      return i.id;
    };
    const [a, b] = [await connect("a.example.edu"), await connect("b.example.edu")];
    await ingestCandidates(db, user.id, read(canvas("event-assignment-123", "Essay 1", url("a.example.edu"))).candidates, { integrationId: a });
    await ingestCandidates(db, user.id, read(cancelFile("UID:event-assignment-123")).candidates, { integrationId: b });
    expect(await states("Essay 1")).toEqual(["active"]);
    await receive(cancelFile("UID:event-assignment-123", `URL:${url("b.example.edu")}`));
    expect(await states("Essay 1")).toEqual(["active"]);
    await receive(cancelFile("UID:event-assignment-123", `URL:${url("a.example.edu")}`));
    expect(await states("Essay 1")).toEqual(["cancelled"]);
  });
});
