/**
 * A late deadline keeps the precision its source gave through storage, re-syncs, student edits, Review,
 * reminders and the calendar feed. A date with no time is stored as the end of that day and marked
 * lateAllDay; nothing shows a time no source stated.
 */
import ICAL from "ical.js";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates } from "../../src/server/engine/ingest";
import type { Candidate } from "../../src/server/core/types";
import { getTaskDetail, resolveConflict, updateTask } from "../../src/server/services/tasks";
import { commitBatch, getBatch, updateItem } from "../../src/server/services/imports";
import { importText } from "../../src/server/services/uploads";
import { generateReminders } from "../../src/server/notifications/scheduler";
import { buildCalendar } from "../../src/server/services/calendar-export";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

const DUE = "2026-12-10T07:59:00.000Z"; // Wed Dec 9, end of day in Los Angeles
const LATE = "2026-12-11T07:59:00.000Z"; // Thu Dec 10, end of day in Los Angeles
const page = (over: Partial<Candidate> = {}): Candidate => ({
  sourceType: "github",
  externalId: "gh:course:final-project",
  title: "Final Project",
  type: "project",
  course: { code: "DSC 190" },
  dueAt: DUE,
  allDay: true,
  dateStatus: "time_assumed",
  lateDueAt: LATE,
  lateAllDay: true,
  evidence: "Final Project due Wednesday, December 9 (Late Deadline: Thursday, December 10)",
  confidence: 0.9,
  timezone: "America/Los_Angeles",
  ...over,
});

let userId: string;
beforeEach(async () => {
  userId = (await createUser(db)).id;
});
const only = async () => {
  const [t] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
  return t;
};

describe("storing a late deadline", () => {
  it("keeps a date-only late deadline date-only, and a stated time timed", async () => {
    await ingestCandidates(db, userId, [page()]);
    expect(await only()).toMatchObject({ lateAllDay: true });
    expect((await only()).lateDueAt?.toISOString()).toBe(LATE);
    const detail = await getTaskDetail(db, userId, (await only()).id);
    expect(detail).toMatchObject({ lateDueAt: LATE, lateAllDay: true });
    expect(detail.sources[0]).toMatchObject({ observedLateDueAt: LATE, observedLateAllDay: true });

    const other = (await createUser(db)).id;
    await ingestCandidates(db, other, [page({ lateDueAt: "2026-12-11T01:00:00.000Z", lateAllDay: undefined })]);
    const [timed] = await db.select().from(s.tasks).where(eq(s.tasks.userId, other));
    expect(timed.lateAllDay).toBe(false);
  });

  it("moves a date-only late deadline to the new date and keeps it date-only", async () => {
    await ingestCandidates(db, userId, [page()]);
    const r = await ingestCandidates(db, userId, [page({ lateDueAt: "2026-12-12T07:59:00.000Z" })]);
    expect(await only()).toMatchObject({ lateAllDay: true });
    expect((await only()).lateDueAt?.toISOString()).toBe("2026-12-12T07:59:00.000Z");
    expect(r.results[0].changes?.join(" ")).toContain("late deadline → Fri Dec 11");
    expect(r.results[0].changes?.join(" ")).not.toMatch(/late deadline → [^,]*11:59/);
  });
});

describe("re-syncing a late deadline stored before precision was kept", () => {
  // The state 1.1 left: the end of the day stored as if the source had said 11:59 PM.
  const storeAsBefore = async () => {
    await ingestCandidates(db, userId, [page()]);
    const t = await only();
    await db.update(s.tasks).set({ lateAllDay: false }).where(eq(s.tasks.id, t.id));
    await db.update(s.taskSources).set({ observedLateAllDay: null }).where(eq(s.taskSources.taskId, t.id));
    return t.id;
  };

  it("stops showing a time when the same source still gives only the date", async () => {
    await storeAsBefore();
    const r = await ingestCandidates(db, userId, [page()]);
    expect(await only()).toMatchObject({ lateAllDay: true });
    expect((await only()).lateDueAt?.toISOString()).toBe(LATE);
    expect(r.results[0].changes).toContain("late deadline has no stated time: Thu Dec 10");
    // Once is enough: the next sync changes nothing.
    const again = await ingestCandidates(db, userId, [page()]);
    expect(again.results[0].action).toBe("unchanged");
  });

  it("keeps the time when another source states that instant", async () => {
    const id = await storeAsBefore();
    await ingestCandidates(db, userId, [page({ sourceType: "gradescope_import", externalId: "gs:1", lateDueAt: LATE, lateAllDay: undefined, crossKeys: [] })], { forceTaskIds: { 0: id } });
    await ingestCandidates(db, userId, [page()]);
    expect(await only()).toMatchObject({ id, lateAllDay: false });
  });

  it("keeps a late deadline the student set themselves", async () => {
    const id = await storeAsBefore();
    await updateTask(db, userId, id, { lateDueAt: "2026-12-12T07:59:00.000Z" });
    await updateTask(db, userId, id, { lateDueAt: LATE });
    await ingestCandidates(db, userId, [page()]);
    expect(await only()).toMatchObject({ lateAllDay: false });
  });
});

describe("a student's choice of time", () => {
  it("survives re-syncs when the source still says the same thing", async () => {
    await ingestCandidates(db, userId, [page()]);
    const id = (await only()).id;
    // The student learned the late deadline is 11:59 PM: same instant, now with a time.
    await updateTask(db, userId, id, { lateDueAt: LATE, lateAllDay: false });
    expect(await only()).toMatchObject({ lateAllDay: false });
    await ingestCandidates(db, userId, [page()]);
    expect(await only()).toMatchObject({ lateAllDay: false });
    await updateTask(db, userId, id, { lateDueAt: LATE, lateAllDay: true });
    await ingestCandidates(db, userId, [page()]);
    expect(await only()).toMatchObject({ lateAllDay: true });
  });

  it("a source that states the time confirms a date-only late deadline", async () => {
    await ingestCandidates(db, userId, [page()]);
    const r = await ingestCandidates(db, userId, [page({ lateAllDay: undefined, evidence: "Late Deadline: Thursday, December 10 at 11:59 PM" })]);
    expect(await only()).toMatchObject({ lateAllDay: false });
    expect(r.results[0].changes?.[0]).toMatch(/^late deadline time confirmed: Thu Dec 10, 11:59 PM/);
  });

  it("clearing the late deadline clears its precision", async () => {
    await ingestCandidates(db, userId, [page()]);
    await updateTask(db, userId, (await only()).id, { lateDueAt: null, lateAllDay: true });
    expect(await only()).toMatchObject({ lateDueAt: null, lateAllDay: false });
  });
});

describe("Review", () => {
  const paste = async () => {
    const user = (await db.select().from(s.users).where(eq(s.users.id, userId)))[0];
    const { batchId } = await importText(db, user, { kind: "syllabus", courseCode: "DSC 190", text: "Final Project due Wednesday, December 9, 2026 (Late Deadline: Thursday, December 10, 2026)" });
    const item = (await getBatch(db, userId, batchId)).items!.find((i) => i.candidate.title === "Final Project")!;
    return { batchId, item };
  };

  it("shows a date-only late deadline as date-only", async () => {
    const { item } = await paste();
    expect(item.candidate.lateAllDay).toBe(true);
    expect(Date.parse(item.candidate.lateDueAt!)).toBe(Date.parse(LATE));
  });

  it("gives a late deadline the student enters the time they entered, and the next sync keeps it", async () => {
    const { batchId, item } = await paste();
    await updateItem(db, userId, batchId, item.id, { lateDueAt: LATE, lateAllDay: false });
    expect((await getBatch(db, userId, batchId)).items!.find((i) => i.id === item.id)!.candidate.lateAllDay).toBe(false);
    await commitBatch(db, userId, batchId);
    const t = await only();
    expect(t.lateAllDay).toBe(false);
    // The source is recorded as having said only the date, so reading it again changes nothing.
    const [src] = await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, t.id));
    expect(src).toMatchObject({ observedLateAllDay: true });
    await ingestCandidates(db, userId, [{ ...page({ sourceType: src.sourceType as Candidate["sourceType"], externalId: src.externalId }) }]);
    expect(await only()).toMatchObject({ lateAllDay: false });
    const moved = "2026-12-14T01:00:00.000Z";
    await ingestCandidates(db, userId, [page({ sourceType: src.sourceType as Candidate["sourceType"], externalId: src.externalId, lateDueAt: moved })]);
    expect((await only()).lateDueAt?.toISOString()).toBe(LATE);
    expect((await getTaskDetail(db, userId, t.id)).conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "late_due_at", proposedValue: moved, status: "pending" }),
    ]));
  });
});

describe("reminders and the calendar feed", () => {
  it("name a date-only late deadline by its day, with no time", async () => {
    await ingestCandidates(db, userId, [page()]);
    const id = (await only()).id;
    // Thu Dec 10, 4 AM in Los Angeles: the project is overdue and the late window is open.
    await generateReminders(db, new Date("2026-12-10T12:00:00Z"));
    const [od] = await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, id), eq(s.notifications.kind, "overdue")));
    expect(od.body).toBe("Was due Wed Dec 9 (time not specified). Late submissions accepted until Thu Dec 10.");

    const cal = new ICAL.Component(ICAL.parse(await buildCalendar(db, userId, new Date("2026-12-01T00:00:00Z"))));
    const ev = new ICAL.Event(cal.getFirstSubcomponent("vevent")!);
    expect(ev.description).toContain("Late submissions until Thu Dec 10\n");
  });

  it("keep a stated late time", async () => {
    await ingestCandidates(db, userId, [page({ lateDueAt: "2026-12-11T01:00:00.000Z", lateAllDay: undefined })]);
    const id = (await only()).id;
    await generateReminders(db, new Date("2026-12-10T12:00:00Z"));
    const [od] = await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, id), eq(s.notifications.kind, "overdue")));
    expect(od.body).toBe("Was due Wed Dec 9 (time not specified). Late submissions accepted until Thu Dec 10, 5:00 PM.");
    const cal = new ICAL.Component(ICAL.parse(await buildCalendar(db, userId, new Date("2026-12-01T00:00:00Z"))));
    expect(new ICAL.Event(cal.getFirstSubcomponent("vevent")!).description).toContain("Late submissions until Thu Dec 10, 5:00 PM");
  });
});

it("asks before replacing a student's late deadline and follows their decision", async () => {
  const original = page({ sourceType: "canvas_api" });
  await ingestCandidates(db, userId, [original]);
  const id = (await only()).id;
  await updateTask(db, userId, id, { lateDueAt: null });
  const changed = { ...original, lateDueAt: "2026-12-12T07:59:00.000Z" };
  await ingestCandidates(db, userId, [changed]);
  expect((await only()).lateDueAt).toBeNull();
  const [proposal] = (await getTaskDetail(db, userId, id)).conflicts;
  expect(proposal).toMatchObject({ field: "late_due_at", proposedValue: changed.lateDueAt, proposedAllDay: true });
  await resolveConflict(db, userId, proposal.id, true);
  expect((await only()).lateDueAt?.toISOString()).toBe(changed.lateDueAt);
  await ingestCandidates(db, userId, [original]);
  expect((await only()).lateDueAt?.toISOString()).toBe(LATE);
});

describe("Canvas removes a late window", () => {
  const canvas = (over: Partial<Candidate> = {}) => page({ sourceType: "canvas_api", ...over });

  it("keeps the regular deadline, removes the late date once, and stops advertising it in the calendar", async () => {
    await ingestCandidates(db, userId, [canvas()]);
    await ingestCandidates(db, userId, [canvas({ lateDueAt: undefined })]);
    expect((await only()).lateDueAt?.toISOString()).toBe(LATE);
    const removed = canvas({ lateDueAt: null });
    await ingestCandidates(db, userId, [removed]);
    await ingestCandidates(db, userId, [removed]);
    const task = await only();
    expect(task).toMatchObject({ dueAt: new Date(DUE), lateDueAt: null, lateAllDay: false });
    const changes = (await getTaskDetail(db, userId, task.id)).changes;
    expect(changes.filter(c => c.field === "late_due_at" && c.newValue === null)).toHaveLength(1);
    expect(await buildCalendar(db, userId, new Date(DUE))).not.toContain("Late submissions until");
  });

  it("withdraws a pending proposal without changing the student's own date", async () => {
    await ingestCandidates(db, userId, [canvas()]);
    const id = (await only()).id;
    await updateTask(db, userId, id, { lateDueAt: DUE });
    await ingestCandidates(db, userId, [canvas({ lateDueAt: "2026-12-13T05:00:00.000Z" })]);
    const [conflict] = (await getTaskDetail(db, userId, id)).conflicts;
    expect(conflict.status).toBe("pending");
    await ingestCandidates(db, userId, [canvas({ lateDueAt: null })]);
    expect((await only()).lateDueAt?.toISOString()).toBe(DUE);
    await expect(resolveConflict(db, userId, conflict.id, true)).rejects.toThrow("Already resolved");
  });

  it("keeps a late date still reported by a second active source", async () => {
    await ingestCandidates(db, userId, [canvas()]);
    const { id } = await only();
    await ingestCandidates(db, userId, [page()], { forceTaskIds: { 0: id } });
    await ingestCandidates(db, userId, [canvas({ lateDueAt: null, dueAt: null, dateStatus: "tbd" })]);
    expect((await only()).lateDueAt?.toISOString()).toBe(LATE);
  });
});
