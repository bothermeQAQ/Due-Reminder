/**
 * Course identity: one course per real course, however often and from however many sources it is
 * imported, and never one course for two different offerings. Also the repair of duplicates that
 * older imports left behind (a course without a standard code, "DSC CAPSTONE", got a new course for
 * every imported item and again on later syncs).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates, previewCandidates } from "../../src/server/engine/ingest";
import { courseKey, findCourse } from "../../src/server/engine/courses";
import { reconcileDuplicateCourses } from "../../src/server/services/course-reconcile";
import { createCourse } from "../../src/server/services/settings";
import { createManualTask } from "../../src/server/services/tasks";
import { deleteAllTaskData, exportData } from "../../src/server/services/accounts";
import type { Candidate } from "../../src/server/core/types";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

const web = (i: number, over: Partial<Candidate> = {}): Candidate => ({
  sourceType: "web",
  externalId: `https://dsc-capstone.org/2026-27/:methodology assignment ${i}`,
  title: `Methodology Assignment ${i}`,
  type: "homework",
  dateStatus: "confirmed",
  dueAt: new Date(Date.UTC(2026, 9, 6 + 7 * i, 6, 59)).toISOString(),
  evidence: `Methodology Assignment ${i} due`,
  confidence: 0.9,
  timezone: "America/Los_Angeles",
  course: { code: "DSC CAPSTONE", name: null },
  ...over,
});
const canvas = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  sourceType: "canvas_ics",
  externalId: `event-assignment-${id}`,
  title: `Homework ${id}`,
  type: "homework",
  dateStatus: "confirmed",
  dueAt: "2026-11-10T07:59:00.000Z",
  evidence: "test",
  confidence: 0.95,
  timezone: "America/Los_Angeles",
  ...over,
});

const coursesOf = (userId: string) => db.select().from(s.courses).where(eq(s.courses.userId, userId));
const tasksOf = (userId: string) => db.select().from(s.tasks).where(eq(s.tasks.userId, userId));

async function term(userId: string, name: string, current = false) {
  const [t] = await db.insert(s.terms).values({ userId, name, startDate: "2026-09-21", endDate: "2026-12-12" }).returning();
  if (current) await db.update(s.userSettings).set({ currentTermId: t.id }).where(eq(s.userSettings.userId, userId));
  return t.id;
}

describe("course identity on import", () => {
  let userId: string;
  beforeEach(async () => {
    userId = (await createUser(db)).id;
  });

  it("imports twelve items of a course without a standard code into one course", async () => {
    const termId = await term(userId, "Fall 2026", true);
    const r = await ingestCandidates(db, userId, Array.from({ length: 12 }, (_, i) => web(i + 1)));
    expect(r.stats.created).toBe(12);
    const cs = await coursesOf(userId);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ code: "DSC CAPSTONE", termId });
    expect(new Set((await tasksOf(userId)).map((t) => t.courseId))).toEqual(new Set([cs[0].id]));
  });

  it("repeated syncs, changed dates and a preview never add courses", async () => {
    await ingestCandidates(db, userId, Array.from({ length: 12 }, (_, i) => web(i + 1)));
    await ingestCandidates(db, userId, Array.from({ length: 12 }, (_, i) => web(i + 1)));
    await ingestCandidates(db, userId, Array.from({ length: 12 }, (_, i) => web(i + 1, { dueAt: "2026-12-04T07:59:00.000Z" })));
    await previewCandidates(db, userId, [web(13)]);
    expect(await coursesOf(userId)).toHaveLength(1);
    expect(await tasksOf(userId)).toHaveLength(12);
  });

  it("the same course from another source, written differently, joins the existing course", async () => {
    await ingestCandidates(db, userId, [web(1)]);
    await ingestCandidates(db, userId, [{ ...web(2), sourceType: "gmail", externalId: "gmail:m1:0", course: { name: "DSC Capstone" } }]);
    await ingestCandidates(db, userId, [{ ...web(3), sourceType: "web", externalId: "other-site:3", course: { code: "dsc-capstone" } }]);
    expect(await coursesOf(userId)).toHaveLength(1);
  });

  it("a Canvas course is identified by its Canvas id, whatever its label", async () => {
    await ingestCandidates(db, userId, [canvas("1", { course: { code: "MUS111_FA26_001", canvasCourseId: "80248", aliases: ["MUS111_FA26_001"] } })]);
    await ingestCandidates(db, userId, [canvas("2", { course: { code: "Music 111 Fall 2026", canvasCourseId: "80248" } })]);
    const cs = await coursesOf(userId);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ code: "MUS 111", canvasCourseId: "80248" });
  });

  it("two Canvas courses with the same code are two offerings, and each keeps its own items", async () => {
    await ingestCandidates(db, userId, [
      canvas("1", { course: { code: "CHEM6A_FA26_A00", canvasCourseId: "111" } }),
      canvas("2", { course: { code: "CHEM6A_FA26_B00", canvasCourseId: "222" } }),
      canvas("3", { course: { code: "CHEM6A_FA26_A00", canvasCourseId: "111" } }),
    ]);
    const cs = await coursesOf(userId);
    expect(cs.map((c) => [c.code, c.canvasCourseId]).sort()).toEqual([["CHEM 6A", "111"], ["CHEM 6A", "222"]]);
    const byCourse = new Map(cs.map((c) => [c.id, c.canvasCourseId]));
    const ts = await tasksOf(userId);
    expect(ts.map((t) => [t.title, byCourse.get(t.courseId!)]).sort()).toEqual([["Homework 1", "111"], ["Homework 2", "222"], ["Homework 3", "111"]]);
  });

  it("a course retaken in a new term stays separate from last term's, and new items go to the current term", async () => {
    const fall = await term(userId, "Fall 2026", true);
    await ingestCandidates(db, userId, [canvas("1", { course: { code: "MATH 20C", canvasCourseId: "500" } })]);
    const winter = await term(userId, "Winter 2027", true);
    await ingestCandidates(db, userId, [canvas("2", { course: { code: "MATH 20C", canvasCourseId: "900" } })]);
    await ingestCandidates(db, userId, [{ ...web(1), course: { code: "MATH 20C" } }]);
    const cs = await coursesOf(userId);
    expect(cs.map((c) => [c.termId, c.canvasCourseId]).sort()).toEqual([[fall, "500"], [winter, "900"]].sort());
    const item = (await tasksOf(userId)).find((t) => t.title === "Methodology Assignment 1")!;
    expect(cs.find((c) => c.id === item.courseId)?.termId).toBe(winter);
  });

  it("learns a platform id for a course first seen without one", async () => {
    await ingestCandidates(db, userId, [{ ...web(1), course: { code: "LTEA 143" } }]);
    await ingestCandidates(db, userId, [canvas("1", { course: { code: "LTEA143_FA26_001", canvasCourseId: "78070" } })]);
    const cs = await coursesOf(userId);
    expect(cs).toHaveLength(1);
    expect(cs[0].canvasCourseId).toBe("78070");
  });

  it("a new course typed with a task, or created twice, reuses the existing course", async () => {
    await ingestCandidates(db, userId, [web(1)]);
    const [existing] = await coursesOf(userId);
    const taskId = await createManualTask(db, userId, { title: "Read paper", type: "reading", newCourseCode: "dsc capstone" } as never, "America/Los_Angeles", false);
    const [t] = await db.select().from(s.tasks).where(eq(s.tasks.id, taskId));
    expect(t.courseId).toBe(existing.id);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, userId));
    const a = await createCourse(db, u, { code: "PHYS 2A" });
    const b = await createCourse(db, u, { code: "phys2a" });
    expect(b).toBe(a);
    expect(await coursesOf(userId)).toHaveLength(2);
  });
});

describe("findCourse", () => {
  const course = (over: Partial<s.Course>): s.Course => ({
    id: Math.random().toString(36), userId: "u", termId: null, code: "X 1", name: null, color: "#000000", aliases: [],
    canvasCourseId: null, gradescopeCourseId: null, muted: false, hidden: false, reminderOffsets: null, isDemo: false,
    createdAt: new Date("2026-09-01"), updatedAt: new Date("2026-09-01"), ...over,
  });

  it("keys a label by its standard code, or by its words when it has none", () => {
    expect(courseKey("DSC190_FA26_A00")).toBe("dsc 190");
    expect(courseKey("DSC CAPSTONE")).toBe(courseKey("dsc-capstone"));
    expect(courseKey("Data Science Capstone")).not.toBe(courseKey("DSC CAPSTONE"));
  });

  it("matches a course's own code for labels without a standard code", () => {
    const c = course({ code: "DSC CAPSTONE" });
    expect(findCourse([c], { code: "DSC Capstone" })).toBe(c);
    expect(findCourse([c], { code: "Data Science Capstone" })).toBeNull();
  });

  it("never matches across conflicting platform ids, and prefers the current term", () => {
    const old = course({ code: "MATH 20C", canvasCourseId: "500", termId: "fall" });
    const now = course({ code: "MATH 20C", termId: "winter", createdAt: new Date("2027-01-04") });
    expect(findCourse([old], { code: "MATH 20C", canvasCourseId: "900" })).toBeNull();
    expect(findCourse([old, now], { code: "MATH 20C" }, "winter")).toBe(now);
    expect(findCourse([old, now], { code: "MATH 20C" }, "fall")).toBe(old);
  });
});

describe("repairing duplicate courses", () => {
  let userId: string;
  let termId: string;
  beforeEach(async () => {
    userId = (await createUser(db)).id;
    termId = await term(userId, "Fall 2026", true);
  });

  /** The shape the old import left: one course per item, then empty ones from a later sync. */
  async function oldImportDuplicates() {
    const made = await db.insert(s.courses).values(Array.from({ length: 24 }, (_, i) => ({ userId, termId, code: "DSC CAPSTONE", color: "#7DA2BF", createdAt: new Date(Date.UTC(2026, 11, 4, i < 12 ? 2 : 4)) }))).returning();
    const items = await db.insert(s.tasks).values(made.slice(0, 12).map((c, i) => ({
      userId, courseId: c.id, title: `Methodology Assignment ${i + 1}`, normalizedTitle: `methodology assignment ${i + 1}`, type: "homework", timezone: "America/Los_Angeles",
      dueAt: new Date(Date.UTC(2026, 9, 6 + 7 * i, 6, 59)), dateStatus: "confirmed",
      status: i % 3 === 0 ? "done" : "open", completedAt: i % 3 === 0 ? new Date() : null,
      description: i === 1 ? "my notes" : null, reminderOffsets: i === 2 ? [60] : null,
    }))).returning();
    await db.insert(s.taskSources).values(items.map((t) => ({ userId, taskId: t.id, sourceType: "web", externalId: `site:${t.normalizedTitle}`, sourceLabel: "dsc-capstone.org", evidence: t.title, confidence: 0.9 })));
    await db.insert(s.taskChanges).values({ userId, taskId: items[0].id, field: "status", kind: "user", sourceType: "manual", oldValue: "open", newValue: "done", evidence: "Marked done" });
    return { made, items };
  }

  it("merges them into one course and keeps every task, source, completion, note and reminder", async () => {
    const { made, items } = await oldImportDuplicates();
    const before = new Map(items.map((t) => [t.id, t]));
    const dry = await reconcileDuplicateCourses(db, { userId, dryRun: true });
    expect(dry).toMatchObject({ groups: 1, merged: 23, movedTasks: 11 });
    expect(await coursesOf(userId)).toHaveLength(24);

    const r = await reconcileDuplicateCourses(db, { userId });
    expect(r).toMatchObject({ groups: 1, merged: 23, movedTasks: 11, skipped: [] });
    const cs = await coursesOf(userId);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ code: "DSC CAPSTONE", termId });
    expect(made.slice(0, 12).map((c) => c.id)).toContain(cs[0].id);

    const after = await tasksOf(userId);
    expect(after).toHaveLength(12);
    for (const t of after) {
      const b = before.get(t.id)!;
      expect(t.courseId).toBe(cs[0].id);
      expect([t.status, t.completedAt?.getTime(), t.description, t.reminderOffsets, t.dueAt?.getTime()]).toEqual([b.status, b.completedAt?.getTime(), b.description, b.reminderOffsets, b.dueAt?.getTime()]);
    }
    expect(await db.select().from(s.taskSources).where(eq(s.taskSources.userId, userId))).toHaveLength(12);
    expect(await db.select().from(s.taskChanges).where(eq(s.taskChanges.userId, userId))).toHaveLength(1);

    const [backup] = await db.select().from(s.courseMerges).where(eq(s.courseMerges.userId, userId));
    expect(backup.survivorId).toBe(cs[0].id);
    expect(backup.merged).toHaveLength(23);
    expect(backup.movedTasks).toHaveLength(11);
    expect(new Set([backup.survivorId, ...backup.merged.map((c) => c.id)])).toEqual(new Set(made.map((c) => c.id)));

    expect(await reconcileDuplicateCourses(db, { userId })).toMatchObject({ groups: 0, merged: 0 });
    await ingestCandidates(db, userId, Array.from({ length: 12 }, (_, i) => web(i + 1)));
    expect(await coursesOf(userId)).toHaveLength(1);
  });

  it("leaves different offerings, terms, demo data and differently set-up courses apart", async () => {
    const winter = await term(userId, "Winter 2027");
    await db.insert(s.courses).values([
      { userId, termId, code: "CHEM 6A", canvasCourseId: "111" },
      { userId, termId, code: "CHEM 6A", canvasCourseId: "222" },
      { userId, termId, code: "PHYS 2A" },
      { userId, termId: winter, code: "PHYS 2A" },
      { userId, termId, code: "BILD 1" },
      { userId, termId, code: "BILD 1", isDemo: true },
      { userId, termId, code: "MUS 111" },
      { userId, termId, code: "MUS 111", muted: true },
      { userId, termId, code: "COGS 9", name: "Intro to Data Science" },
      { userId, termId, code: "COGS 9", name: "Cognitive Science of Data" },
    ]);
    const r = await reconcileDuplicateCourses(db, { userId });
    expect(r.merged).toBe(0);
    expect(r.skipped.map((x) => x.reason).sort()).toEqual(["different Canvas courses", "different names", "muted differently"]);
    expect(await coursesOf(userId)).toHaveLength(10);
  });

  it("only touches the student it was asked about", async () => {
    await oldImportDuplicates();
    const other = (await createUser(db)).id;
    await db.insert(s.courses).values([{ userId: other, code: "DSC CAPSTONE" }, { userId: other, code: "DSC CAPSTONE" }]);
    await reconcileDuplicateCourses(db, { userId });
    expect(await coursesOf(other)).toHaveLength(2);
  });

  it("the merge record is in the data export and goes with Delete all tasks", async () => {
    await oldImportDuplicates();
    await reconcileDuplicateCourses(db, { userId });
    expect((await exportData(db, userId)).courseMerges).toHaveLength(1);
    await deleteAllTaskData(db, userId);
    expect(await db.select().from(s.courseMerges).where(and(eq(s.courseMerges.userId, userId)))).toHaveLength(0);
  });
});
