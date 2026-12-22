/**
 * A deadline's precision travels with every copy of it: change history, Today's recent changes, the task
 * row's "moved" line, conflicts (and accepting one), each source's own reading and the notifications they
 * cause. A date with no time is never shown with the end-of-day time it is stored at; a stated time stays.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates } from "../../src/server/engine/ingest";
import type { Candidate } from "../../src/server/core/types";
import { createManualTask, getTaskDetail, listTasks, listPendingConflicts, loadTaskDTOs, resolveConflict, updateTask } from "../../src/server/services/tasks";
import { buildCalendar } from "../../src/server/services/calendar-export";
import { eventTime } from "../../src/lib/task-rules";
import { createBatch, getBatch, updateItem, commitBatch } from "../../src/server/services/imports";
import { getDashboard } from "../../src/server/services/dashboard";
import { exceptionNote } from "../../src/lib/tasks";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

// End of each day in Los Angeles: how the app stores a date with no time.
const WED = "2026-12-10T07:59:00.000Z";
const THU = "2026-12-11T07:59:00.000Z";
const FRI = "2026-12-12T07:59:00.000Z";
const page = (over: Partial<Candidate> = {}): Candidate => ({
  sourceType: "github",
  externalId: "gh:course:project",
  title: "Project 2",
  type: "project",
  course: { code: "DSC 190" },
  dueAt: WED,
  allDay: true,
  dateStatus: "time_assumed",
  evidence: "Project 2 due Wednesday, December 9",
  confidence: 0.9,
  timezone: "America/Los_Angeles",
  ...over,
});

let user: typeof s.users.$inferSelect;
beforeEach(async () => {
  user = await createUser(db);
});
const only = async () => (await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id)))[0];

describe("change history and recent changes", () => {
  it("record a moved date-only deadline as dates", async () => {
    await ingestCandidates(db, user.id, [page()]);
    await ingestCandidates(db, user.id, [page({ dueAt: THU, evidence: "Project 2 due Thursday, December 10" })]);
    const t = await only();
    const detail = await getTaskDetail(db, user.id, t.id);
    expect(detail.changes[0]).toMatchObject({ field: "due_at", oldValue: WED, newValue: THU, oldAllDay: true, newAllDay: true });
    expect(detail.sources[0]).toMatchObject({ observedDueAt: THU, observedAllDay: true });

    const dash = await getDashboard(db, user);
    expect(dash.recentChanges[0]).toMatchObject({ field: "due_at", oldAllDay: true, newAllDay: true, timezone: "America/Los_Angeles" });

    const [dto] = await loadTaskDTOs(db, user.id);
    expect(dto.recentChange).toMatchObject({ from: WED, to: THU, fromAllDay: true, toAllDay: true });
    // Seen from Tokyo, the date it moved from is still the source's Wednesday.
    expect(exceptionNote(dto, "Asia/Tokyo", Date.parse("2026-12-05T12:00:00Z"))?.text).toBe("Moved from Wed Dec 9");
  });

  it("record a stated time as a time", async () => {
    await ingestCandidates(db, user.id, [page({ sourceType: "canvas_api", externalId: "canvas:1", dueAt: "2026-12-10T01:00:00.000Z", allDay: false, dateStatus: "confirmed" })]);
    await ingestCandidates(db, user.id, [page({ sourceType: "canvas_api", externalId: "canvas:1", dueAt: "2026-12-11T01:00:00.000Z", allDay: false, dateStatus: "confirmed" })]);
    const detail = await getTaskDetail(db, user.id, (await only()).id);
    expect(detail.changes[0]).toMatchObject({ oldAllDay: false, newAllDay: false });
    expect(detail.sources[0].observedAllDay).toBe(false);
  });

  it("record a student's edit with the precision they chose", async () => {
    await ingestCandidates(db, user.id, [page()]);
    const t = await only();
    await updateTask(db, user.id, t.id, { dueAt: "2026-12-11T01:00:00.000Z", allDay: false });
    await updateTask(db, user.id, t.id, { dueAt: FRI, allDay: true });
    const [last, first] = (await getTaskDetail(db, user.id, t.id)).changes.filter((c) => c.field === "due_at" && c.kind === "user");
    expect(first).toMatchObject({ oldAllDay: true, newAllDay: false });
    expect(last).toMatchObject({ oldAllDay: false, newAllDay: true });
  });

  it("leave the precision empty for fields that are not deadlines", async () => {
    await ingestCandidates(db, user.id, [page()]);
    const t = await only();
    await updateTask(db, user.id, t.id, { status: "done" });
    const change = (await getTaskDetail(db, user.id, t.id)).changes.find((c) => c.field === "status")!;
    expect(change).toMatchObject({ oldAllDay: false, newAllDay: false });
    const [row] = await db.select().from(s.taskChanges).where(and(eq(s.taskChanges.taskId, t.id), eq(s.taskChanges.field, "status")));
    expect(row).toMatchObject({ oldAllDay: null, newAllDay: null });
  });
});

describe("conflicts", () => {
  // The student's own time locks the date; the page then moves it, which becomes a question.
  const disputed = async () => {
    await ingestCandidates(db, user.id, [page()]);
    const t = await only();
    await updateTask(db, user.id, t.id, { dueAt: "2026-12-10T01:00:00.000Z", allDay: false });
    await ingestCandidates(db, user.id, [page({ dueAt: FRI, evidence: "Project 2 due Friday, December 11" })], { notify: true });
    return t.id;
  };

  it("show a date-only proposal as a date, in the list, the task and the notification", async () => {
    const id = await disputed();
    const [c] = await listPendingConflicts(db, user.id);
    expect(c).toMatchObject({ field: "due_at", currentAllDay: false, proposedAllDay: true, timezone: "America/Los_Angeles" });
    expect((await getTaskDetail(db, user.id, id)).conflicts[0]).toMatchObject({ currentAllDay: false, proposedAllDay: true });
    const [note] = await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, id), eq(s.notifications.kind, "conflict")));
    expect(note.body).toMatch(/ says Fri Dec 11, current is Wed Dec 9, 5:00 PM/);
    expect(note.body).not.toContain("11:59");
  });

  it("retires an obsolete proposal when the source returns to the student's date", async () => {
    await disputed();
    const [old] = await listPendingConflicts(db, user.id);
    const dueAt = "2026-12-10T01:00:00.000Z";
    await ingestCandidates(db, user.id, [page({ dueAt, allDay: false, dateStatus: "confirmed" })]);
    expect(await listPendingConflicts(db, user.id)).toEqual([]);
    await expect(resolveConflict(db, user.id, old.id, true)).rejects.toThrow("Already resolved");
    expect((await only()).dueAt?.toISOString()).toBe(dueAt);
  });

  it.each([true, false])("an old screen cannot resolve a newer proposal (accept: %s)", async (accept) => {
    await disputed();
    const [old] = await listPendingConflicts(db, user.id);
    await ingestCandidates(db, user.id, [page({ dueAt: THU })]);
    await expect(resolveConflict(db, user.id, old.id, accept)).rejects.toMatchObject({ status: 409 });
    const pending = await listPendingConflicts(db, user.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].proposedValue).toBe(THU);
    expect((await only()).dueAt?.toISOString()).toBe(old.currentValue);
    await resolveConflict(db, user.id, pending[0].id, true);
    expect((await only()).dueAt?.toISOString()).toBe(THU);
  });

  it("an old proposal cannot overwrite a date the student just edited on another device", async () => {
    const id = await disputed();
    const [old] = await listPendingConflicts(db, user.id);
    await updateTask(db, user.id, id, { dueAt: THU });
    await expect(resolveConflict(db, user.id, old.id, true)).rejects.toMatchObject({ status: 409 });
    expect((await only()).dueAt?.toISOString()).toBe(THU);
    expect(await listPendingConflicts(db, user.id)).toEqual([]);
  });

  it("rechecks the current value before applying a pending record from an older version", async () => {
    const id = await disputed();
    const [old] = await listPendingConflicts(db, user.id);
    await db.update(s.tasks).set({ dueAt: new Date(THU) }).where(eq(s.tasks.id, id));
    await expect(resolveConflict(db, user.id, old.id, true)).rejects.toMatchObject({ status: 409 });
    expect((await only()).dueAt?.toISOString()).toBe(THU);
    expect(await listPendingConflicts(db, user.id)).toEqual([]);
  });

  it("accepting a date-only proposal makes the deadline a date, and history says so", async () => {
    const id = await disputed();
    const [c] = await listPendingConflicts(db, user.id);
    await resolveConflict(db, user.id, c.id, true);
    expect(await only()).toMatchObject({ allDay: true, dateStatus: "time_assumed" });
    expect((await only()).dueAt?.toISOString()).toBe(FRI);
    const change = (await getTaskDetail(db, user.id, id)).changes.find((x) => x.kind === "conflict_resolved")!;
    expect(change).toMatchObject({ oldAllDay: false, newAllDay: true });
  });

  it("accepting a timed proposal keeps its time", async () => {
    await ingestCandidates(db, user.id, [page()]);
    const t = await only();
    await updateTask(db, user.id, t.id, { dueAt: WED, allDay: true });
    await ingestCandidates(db, user.id, [page({ dueAt: "2026-12-12T01:00:00.000Z", allDay: false, dateStatus: "confirmed", evidence: "Project 2 due Friday, December 11 at 5 PM" })]);
    const [c] = await listPendingConflicts(db, user.id);
    expect(c).toMatchObject({ currentAllDay: true, proposedAllDay: false });
    await resolveConflict(db, user.id, c.id, true);
    expect(await only()).toMatchObject({ allDay: false, dateStatus: "confirmed" });
  });
});

describe("week-only tasks", () => {
  it("does not export an incomplete exam week as an appointment on its first day", async () => {
    await ingestCandidates(db, user.id, [page({ type: "final", dateStatus: "week_only", dueAt: null, startAt: WED, endAt: null })]);
    expect((await only()).startAt).toEqual(new Date(WED));
    expect(eventTime(await only())).toBeNull();
    expect(await buildCalendar(db, user.id, new Date(WED))).not.toContain("BEGIN:VEVENT");
  });

  it("includes overlapping weeks in calendar queries without inventing an exam time", async () => {
    await ingestCandidates(db, user.id, [page({ type: "final", dueAt: null, startAt: WED, endAt: FRI, dateStatus: "week_only" })]);
    const [exam] = await listTasks(db, user.id, { from: THU, to: THU });
    expect(eventTime(exam)).toBeNull();
    expect(await listTasks(db, user.id, { from: "2026-12-13T00:00:00Z" })).toHaveLength(0);
    const calendar = await buildCalendar(db, user.id, new Date(WED));
    expect(calendar).toContain("DTSTART;VALUE=DATE:20261209");
    expect(calendar).toContain("DTEND;VALUE=DATE:20261212");
    await updateTask(db, user.id, exam.id, { dueAt: THU, allDay: false });
    expect(await only()).toMatchObject({ dueAt: new Date(THU), dateStatus: "confirmed", startAt: null, endAt: null });
    expect(eventTime(await only())).toBe(Date.parse(THU));
  });
});

it("lists only unscheduled work under No date", async () => {
  const exam = await createManualTask(db, user.id, { type: "exam", title: "Exam 1", startAt: WED }, "UTC", false);
  expect((await getTaskDetail(db, user.id, exam)).dateStatus).toBe("confirmed");
  await createManualTask(db, user.id, { type: "final", title: "Final", dateStatus: "week_only", startAt: WED, endAt: FRI }, "UTC", false);
  await createManualTask(db, user.id, { type: "assignment", title: "Paper" }, "UTC", false);
  expect((await listTasks(db, user.id, { status: "needs_date" })).map(t => t.title)).toEqual(["Paper"]);
});

it("preserves manual deadline precision in the source and records edits at the same instant", async () => {
  const id = await createManualTask(db, user.id, {
    type: "assignment", title: "Essay", dueAt: WED, allDay: true, lateDueAt: THU, lateAllDay: true,
  }, user.timezone, false);
  let detail = await getTaskDetail(db, user.id, id);
  expect(detail.sources[0]).toMatchObject({ observedDueAt: WED, observedAllDay: true, observedLateDueAt: THU, observedLateAllDay: true });
  await updateTask(db, user.id, id, { dueAt: WED, allDay: false, lateDueAt: THU, lateAllDay: false });
  detail = await getTaskDetail(db, user.id, id);
  for (const field of ["due_at", "late_due_at"]) {
    expect(detail.changes.find(c => c.field === field)).toMatchObject({ oldAllDay: true, newAllDay: false });
  }
  await updateTask(db, user.id, id, { lateDueAt: null });
  expect((await getTaskDetail(db, user.id, id)).sources[0]).toMatchObject({
    observedDueAt: WED, observedAllDay: false, observedLateDueAt: null,
  });
});


it("honors reminder and submission choices when a manual task is created", async () => {
  const task = { type: "assignment" as const, title: "Essay", dueAt: WED };
  const muted = await createManualTask(db, user.id, { ...task, reminderOffsets: [] }, user.timezone, false);
  expect((await getTaskDetail(db, user.id, muted)).reminderOffsets).toEqual([]);
  const submitted = await createManualTask(db, user.id, {
    ...task, reminderOffsets: [60, 1440, 60], submissionStatus: "submitted",
  }, user.timezone, false);
  expect(await getTaskDetail(db, user.id, submitted)).toMatchObject({ reminderOffsets: [1440, 60], submissionStatus: "submitted" });
  expect((await listTasks(db, user.id, { status: "done" })).map(t => t.id)).toEqual([submitted]);
});

describe("exam changes reach the calendar and reminder clock", () => {
  const exam = (over: Partial<Candidate> = {}) => page({
    type: "midterm", sourceType: "canvas_api", title: "Midterm 2", allDay: false, dateStatus: "confirmed",
    startAt: WED, dueAt: WED, endAt: new Date(Date.parse(WED) + 3_600_000).toISOString(), ...over,
  });

  it.each([WED, null])("moves the reminder clock in Review and keeps the source deadline (%s)", async (dueAt) => {
    const batch = await createBatch(db, user.id, { sourceType: "canvas_api", label: "Midterm", candidates: [exam({ dueAt })] });
    const [item] = (await getBatch(db, user.id, batch)).items!;
    await updateItem(db, user.id, batch, item.id, { dueAt: THU });
    await commitBatch(db, user.id, batch);
    const t = await only();
    expect(t).toMatchObject({ startAt: new Date(THU), endAt: null, dueLockedByUser: true });
    expect(eventTime(t)).toBe(Date.parse(THU));
    expect((await getTaskDetail(db, user.id, t.id)).sources[0].observedDueAt).toBe(dueAt);
  });

  it("keeps a time explicitly chosen in Review even when it matches the assumed end of day", async () => {
    const batch = await createBatch(db, user.id, { sourceType: "github", label: "Project 2", candidates: [page()] });
    const [item] = (await getBatch(db, user.id, batch)).items!;
    await updateItem(db, user.id, batch, item.id, { dueAt: WED, allDay: false });
    await commitBatch(db, user.id, batch);
    expect(await only()).toMatchObject({ allDay: false, dueLockedByUser: true });
    await ingestCandidates(db, user.id, [page({ dueAt: FRI })]);
    expect((await only()).dueAt?.toISOString()).toBe(WED);
    expect(await listPendingConflicts(db, user.id)).toHaveLength(1);
  });

  it("drops an obsolete end when the student moves the exam to a different day", async () => {
    await ingestCandidates(db, user.id, [exam()]);
    const { id } = await only();
    await updateTask(db, user.id, id, { dueAt: THU, startAt: THU, allDay: false });
    expect(await only()).toMatchObject({ startAt: new Date(THU), endAt: null });
  });

  it("uses the accepted time when a course changes a manually rescheduled exam", async () => {
    await ingestCandidates(db, user.id, [exam()]);
    const { id } = await only();
    await updateTask(db, user.id, id, { dueAt: THU, startAt: THU, allDay: false });
    await ingestCandidates(db, user.id, [exam({ dueAt: FRI, startAt: FRI, endAt: null })]);
    const [conflict] = await listPendingConflicts(db, user.id);
    await resolveConflict(db, user.id, conflict.id, true);
    expect(eventTime(await only())).toBe(Date.parse(FRI));
    expect(await listTasks(db, user.id, { from: THU, to: THU })).toEqual([]);
  });

  it("stops reminding when the platform withdraws the exam time", async () => {
    await ingestCandidates(db, user.id, [exam()]);
    await ingestCandidates(db, user.id, [exam({ dueAt: null, startAt: null, endAt: null, dateStatus: "tbd" })]);
    expect(eventTime(await only())).toBeNull();
    expect(await buildCalendar(db, user.id, new Date(WED))).not.toContain("BEGIN:VEVENT");
  });

  it("drops a previously announced week when Canvas returns to date pending", async () => {
    await ingestCandidates(db, user.id, [exam({ dueAt: null, startAt: WED, endAt: FRI, dateStatus: "week_only" })]);
    await ingestCandidates(db, user.id, [exam({ dueAt: null, startAt: null, endAt: null, dateStatus: "tbd" })]);
    expect(await only()).toMatchObject({ startAt: null, endAt: null, dateStatus: "tbd" });
    expect(await buildCalendar(db, user.id, new Date(WED))).not.toContain("BEGIN:VEVENT");
  });

  it("moves a source-owned finals week and removes an obsolete precise date", async () => {
    await ingestCandidates(db, user.id, [exam()]);
    const window = exam({ dueAt: null, startAt: THU, endAt: FRI, allDay: true, dateStatus: "week_only", dateText: "Finals week" });
    await ingestCandidates(db, user.id, [window]);
    expect(await only()).toMatchObject({ dueAt: null, startAt: new Date(THU), dateStatus: "week_only" });
    await ingestCandidates(db, user.id, [{ ...window, startAt: WED }]);
    expect((await only()).startAt?.toISOString()).toBe(WED);
    await updateTask(db, user.id, (await only()).id, { dueAt: FRI, allDay: false });
    await ingestCandidates(db, user.id, [window]);
    expect(eventTime(await only())).toBe(Date.parse(FRI));
  });
});
