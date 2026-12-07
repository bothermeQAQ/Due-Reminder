import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates, markMissingAsRemoved, previewCandidates } from "../../src/server/engine/ingest";
import type { Candidate } from "../../src/server/core/types";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

const base = (over: Partial<Candidate>): Candidate => ({
  sourceType: "canvas_ics",
  externalId: "x",
  title: "Homework 3",
  type: "homework",
  dateStatus: "confirmed",
  evidence: "test",
  confidence: 0.95,
  timezone: "America/Los_Angeles",
  ...over,
});

describe("deduplication across sources", () => {
  let userId: string;
  beforeEach(async () => {
    userId = (await createUser(db)).id;
  });

  it("merges the same assignment from Canvas ICS, Gradescope import and Gmail into one task", async () => {
    const due = "2026-12-02T07:59:00.000Z"; // Tue Dec 1, 11:59 PM PT
    await ingestCandidates(db, userId, [
      base({ externalId: "event-assignment-501", title: "Homework 3 [DSC190_FA26_A00]", course: { code: "DSC190_FA26_A00", canvasCourseId: "77" }, dueAt: due, crossKeys: ["canvas:assignment:501"] }),
    ]);
    await ingestCandidates(db, userId, [
      base({ sourceType: "gradescope_import", externalId: "gs:9001", title: "Homework 3", course: { name: "DSC 190 - Fall 2026", gradescopeCourseId: "1410894" }, dueAt: due, lateDueAt: "2026-12-03T07:59:00.000Z", submissionStatus: "submitted" }),
    ]);
    const r = await ingestCandidates(db, userId, [
      base({ sourceType: "gmail", externalId: "gmail:abc:0", title: "Homework 3", course: { code: "DSC 190" }, dueAt: due, intent: "reminder", confidence: 0.8 }),
    ]);
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all).toHaveLength(1);
    expect(all[0].lateDueAt?.toISOString()).toBe("2026-12-03T07:59:00.000Z");
    expect(all[0].submissionStatus).toBe("submitted");
    const sources = await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, all[0].id));
    expect(sources.map((x) => x.sourceType).sort()).toEqual(["canvas_ics", "gmail", "gradescope_import"]);
    expect(r.results[0].action).toBe("linked");
    const courses = await db.select().from(s.courses).where(eq(s.courses.userId, userId));
    expect(courses).toHaveLength(1);
    expect(courses[0].code).toBe("DSC 190");
  });

  it("keeps Homework 1 of two different courses separate", async () => {
    await ingestCandidates(db, userId, [
      base({ externalId: "a1", title: "Homework 1", course: { code: "DSC 190" }, dueAt: "2026-10-07T06:59:00.000Z" }),
      base({ externalId: "a2", title: "Homework 1", course: { code: "MATH 18" }, dueAt: "2026-10-07T06:59:00.000Z" }),
    ]);
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all).toHaveLength(2);
    expect(new Set(all.map((t) => t.courseId)).size).toBe(2);
  });

  it("does not merge similarly named items with different numbers", async () => {
    await ingestCandidates(db, userId, [
      base({ externalId: "p1", title: "Project Milestone 1", type: "project", course: { code: "DSC 190" }, dueAt: "2026-11-01T06:59:00.000Z" }),
      base({ externalId: "p2", title: "Project Milestone 2", type: "project", course: { code: "DSC 190" }, dueAt: "2026-11-02T07:59:00.000Z" }),
      base({ sourceType: "syllabus_text", externalId: "s1", title: "Project milestone 2", type: "project", course: { code: "DSC 190" }, dueAt: "2026-11-02T07:59:00.000Z", confidence: 0.8 }),
    ]);
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all.map((t) => t.title).sort()).toEqual(["Project Milestone 1", "Project Milestone 2"]);
  });

  it("an email without a course does not merge into one of two same-named tasks", async () => {
    await ingestCandidates(db, userId, [
      base({ externalId: "h1", title: "Homework 1", course: { code: "DSC 190" }, dueAt: "2026-10-07T06:59:00.000Z" }),
      base({ externalId: "h2", title: "Homework 1", course: { code: "COGS 108" }, dueAt: "2026-10-07T06:59:00.000Z" }),
    ]);
    const r = await ingestCandidates(db, userId, [base({ sourceType: "email_text", externalId: "e1", title: "Homework 1", dueAt: "2026-10-07T06:59:00.000Z", intent: "cancellation" })]);
    expect(r.results[0].action).toBe("skipped_no_match");
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all.every((t) => t.lifecycle === "active")).toBe(true);
  });
});

describe("deadline change detection", () => {
  let userId: string;
  beforeEach(async () => {
    userId = (await createUser(db)).id;
  });

  it("applies an instructor extension email and keeps history; stale Canvas repeats don't revert it", async () => {
    const friday = "2026-11-28T07:59:00.000Z"; // Fri Nov 27 11:59 PM PT
    await ingestCandidates(db, userId, [base({ externalId: "event-assignment-8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: friday, evidenceAt: "2026-11-01T00:00:00.000Z" })]);
    const r = await ingestCandidates(
      db,
      userId,
      [
        base({
          sourceType: "gmail",
          externalId: "gmail:m1:0",
          title: "Assignment 08",
          type: "assignment",
          course: { code: "DSC 190" },
          dueAt: "2026-11-30T07:59:00.000Z",
          previousDueAt: friday,
          inheritTime: true,
          intent: "extension",
          evidence: "Assignment 08 has been extended from Friday to Sunday.",
          evidenceAt: "2026-11-25T18:00:00.000Z",
          confidence: 0.75,
        }),
      ],
      { notify: true },
    );
    expect(r.results[0].action).toBe("updated");
    let [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(task.dueAt?.toISOString()).toBe("2026-11-30T07:59:00.000Z");
    const changes = await db.select().from(s.taskChanges).where(eq(s.taskChanges.taskId, task.id));
    expect(changes).toHaveLength(1);
    expect(changes[0].oldValue).toBe("2026-11-28T07:59:00.000Z");
    expect(changes[0].sourceType).toBe("gmail");
    expect(changes[0].evidence).toContain("extended");
    const notes = await db.select().from(s.notifications).where(eq(s.notifications.userId, userId));
    expect(notes.some((n) => n.kind === "change" && n.title.startsWith("Deadline extended"))).toBe(true);

    // Canvas feed still says Friday (unchanged observation) → no revert.
    const again = await ingestCandidates(db, userId, [base({ externalId: "event-assignment-8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: friday })]);
    expect(again.results[0].action).toBe("unchanged");
    [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(task.dueAt?.toISOString()).toBe("2026-11-30T07:59:00.000Z");

    // Canvas later changes to Monday → new information wins.
    await ingestCandidates(db, userId, [base({ externalId: "event-assignment-8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: "2026-12-01T07:59:00.000Z", evidenceAt: "2026-11-27T00:00:00.000Z" })]);
    [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(task.dueAt?.toISOString()).toBe("2026-12-01T07:59:00.000Z");
  });

  it("records a conflict when a syllabus disagrees with Canvas instead of overwriting", async () => {
    await ingestCandidates(db, userId, [base({ externalId: "event-assignment-1", title: "Homework 1", course: { code: "DSC 190" }, dueAt: "2026-10-07T06:59:00.000Z" })]);
    const r = await ingestCandidates(db, userId, [
      base({ sourceType: "syllabus_pdf", externalId: "pdf:hw1", title: "Homework 1", course: { code: "DSC 190" }, dueAt: "2026-10-08T06:59:00.000Z", confidence: 0.85 }),
    ]);
    expect(r.results[0].action).toBe("conflict");
    const [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(task.dueAt?.toISOString()).toBe("2026-10-07T06:59:00.000Z");
    const conflicts = await db.select().from(s.taskConflicts).where(eq(s.taskConflicts.taskId, task.id));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].status).toBe("pending");
  });

  it("confirms an assumed time once the source states it, without moving or announcing the deadline", async () => {
    const dec4 = "2026-12-05T07:59:00.000Z"; // Fri Dec 4, 11:59 PM PT
    const item = (over: Partial<Candidate>) =>
      base({ sourceType: "web", externalId: "web:project", title: "Project", type: "project", course: { code: "DSC 180A" }, dueAt: dec4, confidence: 0.85, ...over });
    await ingestCandidates(db, userId, [item({ dateStatus: "time_assumed", allDay: true, evidence: "Project due Dec 4th" })]);
    const r = await ingestCandidates(db, userId, [item({ dateStatus: "confirmed", allDay: false, evidence: "Submit your Q1 project (By 11.59pm, Friday, Dec 4th)" })], { notify: true });
    expect(r.results[0].action).toBe("updated");
    const [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(task.dueAt?.toISOString()).toBe(dec4);
    expect(task).toMatchObject({ dateStatus: "confirmed", allDay: false, dueLockedByUser: false });
    expect(await db.select().from(s.notifications).where(eq(s.notifications.userId, userId))).toHaveLength(0);
    expect(await db.select().from(s.taskChanges).where(eq(s.taskChanges.taskId, task.id))).toHaveLength(0);
    const again = await ingestCandidates(db, userId, [item({ dateStatus: "confirmed", allDay: false })]);
    expect(again.results[0].action).toBe("unchanged");
  });

  it("leaves an assumed time alone when the student set the date, or when only an all-day event shows it", async () => {
    const dec4 = "2026-12-05T07:59:00.000Z";
    const item = (externalId: string, title: string, over: Partial<Candidate>) =>
      base({ sourceType: "web", externalId, title, type: "project", course: { code: "DSC 180A" }, dueAt: dec4, confidence: 0.85, ...over });
    await ingestCandidates(db, userId, [item("a", "Proposal", { dateStatus: "time_assumed", allDay: true }), item("b", "Poster", { dateStatus: "time_assumed", allDay: true })]);
    await db.update(s.tasks).set({ dueLockedByUser: true }).where(and(eq(s.tasks.userId, userId), eq(s.tasks.title, "Proposal")));
    await ingestCandidates(db, userId, [item("a", "Proposal", { dateStatus: "confirmed", allDay: false }), item("b", "Poster", { dateStatus: "confirmed", allDay: true })]);
    const rows = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    for (const t of rows) expect(t).toMatchObject({ dateStatus: "time_assumed", allDay: true });
  });

  it("is idempotent: re-ingesting the same snapshot creates nothing new", async () => {
    const batch = [
      base({ externalId: "event-assignment-10", title: "Lab 1", type: "lab", course: { code: "DSC 190" }, dueAt: "2026-10-10T06:59:00.000Z" }),
      base({ externalId: "event-assignment-11", title: "Lab 2", type: "lab", course: { code: "DSC 190" }, dueAt: "2026-10-17T06:59:00.000Z" }),
    ];
    await ingestCandidates(db, userId, batch, { notify: true });
    const r2 = await ingestCandidates(db, userId, batch, { notify: true });
    expect(r2.stats).toMatchObject({ created: 0, unchanged: 2 });
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all).toHaveLength(2);
    const notes = await db.select().from(s.notifications).where(eq(s.notifications.userId, userId));
    expect(notes).toHaveLength(2);
  });

  it("marks items missing from a snapshot as removed only inside the feed window", async () => {
    const integ = (await db.insert(s.integrations).values({ userId, kind: "canvas_ics", label: "Canvas", status: "connected" }).returning())[0];
    const now = new Date("2026-11-26T00:00:00Z");
    await ingestCandidates(
      db,
      userId,
      [
        base({ externalId: "event-assignment-old", title: "Quiz 1", type: "quiz", course: { code: "DSC 190" }, dueAt: "2026-10-01T06:59:00.000Z" }),
        base({ externalId: "event-assignment-gone", title: "Quiz 7", type: "quiz", course: { code: "DSC 190" }, dueAt: "2026-12-01T06:59:00.000Z" }),
      ],
      { integrationId: integ.id },
    );
    const removed = await markMissingAsRemoved(db, userId, {
      integrationId: integ.id,
      sourceType: "canvas_ics",
      seenExternalIds: [],
      window: { start: new Date(now.getTime() - 30 * 86400000), end: new Date(now.getTime() + 366 * 86400000) },
      notify: false,
      now,
    });
    expect(removed).toBe(1);
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all.find((t) => t.title === "Quiz 7")?.lifecycle).toBe("removed_at_source");
    expect(all.find((t) => t.title === "Quiz 1")?.lifecycle).toBe("active"); // aged out of the feed, not deleted
  });

  it("preview does not write anything", async () => {
    const res = await previewCandidates(db, userId, [base({ externalId: "pv", title: "Homework 9", dueAt: "2026-12-01T07:59:00.000Z", course: { code: "DSC 190" } })]);
    expect(res[0].action).toBe("created");
    const all = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(all).toHaveLength(0);
    const cs = await db.select().from(s.courses).where(eq(s.courses.userId, userId));
    expect(cs).toHaveLength(0);
  });
});

describe("documents of unknown date vs. change announcements", () => {
  it("an extension email updates a deadline that came from a static web page", async () => {
    const userId = (await createUser(db)).id;
    await ingestCandidates(db, userId, [base({ sourceType: "github", externalId: "gh:a8", title: "Assignment 08: Logging Into a Remote Server with SSH", type: "assignment", course: { code: "DSC 190" }, dueAt: "2026-11-25T07:59:00.000Z", evidenceAt: null, confidence: 0.85 })]);
    const r = await ingestCandidates(db, userId, [base({ sourceType: "email_text", externalId: "e:a8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: "2026-11-30T07:59:00.000Z", intent: "extension", evidenceAt: "2026-11-23T17:30:00.000Z", confidence: 0.85 })]);
    expect(r.results[0].action).toBe("updated");
    const [t] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(t.title).toBe("Assignment 08: Logging Into a Remote Server with SSH");
    expect(t.dueAt?.toISOString()).toBe("2026-11-30T07:59:00.000Z");
  });

  it("a syllabus or page added after an extension, restating the date it replaced, neither moves it back nor asks", async () => {
    const userId = (await createUser(db)).id;
    const original = "2026-12-02T07:59:00.000Z"; // Tue Dec 1 11:59 PM PT
    const extended = "2026-12-03T07:59:00.000Z";
    await ingestCandidates(db, userId, [base({ externalId: "event-hw3", course: { code: "DATA 101" }, dueAt: original, evidenceAt: "2026-11-01T00:00:00.000Z" })]);
    await ingestCandidates(db, userId, [base({ sourceType: "email_file", externalId: "eml:hw3", course: { code: "DATA 101" }, dueAt: extended, intent: "extension", evidenceAt: "2026-11-30T18:00:00.000Z", confidence: 0.85 })]);
    for (const sourceType of ["syllabus_pdf", "web"] as const) {
      const r = await ingestCandidates(db, userId, [base({ sourceType, externalId: `${sourceType}:hw3`, course: { code: "DATA 101" }, dueAt: original, confidence: 0.9 })]);
      expect(r.results[0].action).toBe("linked");
    }
    const [t] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(t.dueAt?.toISOString()).toBe(extended);
    expect(await db.select().from(s.taskConflicts).where(eq(s.taskConflicts.taskId, t.id))).toHaveLength(0);
    // The page changing its date later is new information, as before.
    const later = await ingestCandidates(db, userId, [base({ sourceType: "web", externalId: "web:hw3", course: { code: "DATA 101" }, dueAt: "2026-12-04T07:59:00.000Z", confidence: 0.9 })]);
    expect(later.results[0].action).not.toBe("linked");
  });
});
