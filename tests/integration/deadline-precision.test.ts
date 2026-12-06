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
import { getTaskDetail, listPendingConflicts, loadTaskDTOs, resolveConflict, updateTask } from "../../src/server/services/tasks";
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
