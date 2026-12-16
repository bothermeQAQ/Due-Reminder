/**
 * Files and pasted text from apps that ask for it (web and iOS from 1.2) are routed like a sync: what
 * code established becomes tasks at once, and only exceptions wait in Review. The 1.0 and 1.1 apps,
 * which don't ask, still get every item in one review, which they open.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { presetByName } from "../../src/server/core/terms";
import { getBatch } from "../../src/server/services/imports";
import { importText } from "../../src/server/services/uploads";

let db: DB;
let close: () => Promise<void>;
beforeEach(async () => ({ db, close } = await createTestDb()));
afterEach(async () => close());

async function student() {
  const u = await createUser(db, undefined, { timezone: "America/New_York" });
  const { id: _id, schools: _schools, ...preset } = presetByName("Fall 2026")! as ReturnType<typeof presetByName> & { schools?: unknown };
  void _id;
  void _schools;
  const [t] = await db.insert(s.terms).values({ userId: u.id, ...preset }).returning();
  await db.update(s.userSettings).set({ currentTermId: t.id }).where(eq(s.userSettings.userId, u.id));
  return u;
}
const tasksOf = async (userId: string) => (await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).sort((a, b) => a.title.localeCompare(b.title));
const local = (d: Date | null) => d && new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);

const SYLLABUS = [
  "CSE 100 Syllabus",
  "Homework 1 is due Friday, October 9, 2026 at 11:59 PM.",
  "Homework 2 is due Friday, October 16, 2026 at 11:59 PM.",
  "The project proposal is due in Week 5.",
  "Optional extra credit assignment due Friday, October 30, 2026 at 11:59 PM.",
  "The final project is due TBA.",
].join("\n");

describe("a pasted syllabus", () => {
  it("adds what code established and keeps only exceptions for Review", async () => {
    const u = await student();
    const r = await importText(db, u, { kind: "syllabus", courseCode: "CSE 100", text: SYLLABUS, route: true });
    expect(r).toMatchObject({ found: 5, added: 3, toReview: 2 });
    // Stated days and times, read where the course is, in its course.
    const tasks = await tasksOf(u.id);
    expect(tasks.map((t) => [t.title, local(t.dueAt), t.requirement])).toEqual([
      ["Homework 1", "Oct 9, 11:59 PM", "required"],
      ["Homework 2", "Oct 16, 11:59 PM", "required"],
      ["Project Proposal", null, "required"],
    ]);
    const [course] = await db.select().from(s.courses).where(eq(s.courses.userId, u.id));
    expect(tasks.every((t) => t.courseId === course.id)).toBe(true);
    // Only a week: added as that week of the term calendar, with no day or time made up.
    const proposal = tasks.find((t) => t.title === "Project Proposal")!;
    expect([proposal.dateStatus, proposal.dateText, proposal.allDay, local(proposal.startAt), local(proposal.endAt)]).toEqual(["week_only", "Week 5", true, "Oct 26, 12:00 AM", "Nov 1, 11:59 PM"]);
    // No date at all: the student's call.
    const review = (await getBatch(db, u.id, r.batchId!)).items!.map((i) => i.candidate);
    expect(review).toHaveLength(2);
    expect(review).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "Assignment", warnings: expect.arrayContaining(["Optional."]) }),
      expect.objectContaining({ title: "Final Project", dateStatus: "tbd" }),
    ]));
    // Importing it again adds nothing and asks nothing again.
    const again = await importText(db, u, { kind: "syllabus", courseCode: "CSE 100", text: SYLLABUS, route: true });
    expect(again).toMatchObject({ found: 5, added: 0, toReview: 0, batchId: null });
    expect(await tasksOf(u.id)).toHaveLength(3);
  });

  it("goes to one review whole when the app doesn't ask, as the 1.0 and 1.1 apps expect", async () => {
    const u = await student();
    const r = await importText(db, u, { kind: "syllabus", courseCode: "CSE 100", text: SYLLABUS });
    expect(typeof r.batchId).toBe("string");
    expect(r).toMatchObject({ found: 5, added: 0, toReview: 5 });
    expect((await getBatch(db, u.id, r.batchId)).items).toHaveLength(5);
    expect(await tasksOf(u.id)).toHaveLength(0);
  });

  it("goes to Review whole for a student who asked to review everything", async () => {
    const u = await student();
    await db.update(s.userSettings).set({ autoImportThreshold: 1 }).where(eq(s.userSettings.userId, u.id));
    const r = await importText(db, u, { kind: "syllabus", courseCode: "CSE 100", text: SYLLABUS, route: true });
    expect(r).toMatchObject({ found: 5, added: 0, toReview: 5 });
    expect(await tasksOf(u.id)).toHaveLength(0);
  });

  it("says nothing was found without making a review", async () => {
    const u = await student();
    const r = await importText(db, u, { kind: "syllabus", text: "Welcome to the course. Office hours are on the website.", route: true });
    expect(r).toMatchObject({ found: 0, added: 0, toReview: 0, batchId: null });
    expect(await db.select().from(s.importBatches)).toHaveLength(0);
  });
});

describe("pasted cells and class posts", () => {
  it("adds a dated row at once, but a class forum post that moves it waits in Review", async () => {
    const u = await student();
    const row = await importText(db, u, { kind: "spreadsheet", route: true, text: "Title\tDue date\tCourse\nLab 4\t2026-10-14 17:00\tBIO 101" });
    expect(row).toMatchObject({ batchId: null, found: 1, added: 1, toReview: 0 });
    const [lab] = await tasksOf(u.id);
    // Read in the term's zone (Pacific), not the student's (New York).
    expect(local(lab.dueAt)).toBe("Oct 14, 5:00 PM");

    // Students post on Ed and Piazza too, so a pasted post never moves a deadline on its own.
    const post = await importText(db, u, { kind: "class_post", route: true, platform: "Piazza", courseCode: "BIO 101", referenceDate: "2026-10-12", text: "Lab 4 is extended to Friday at 5 pm." });
    expect(post).toMatchObject({ found: 1, added: 0, updated: 0, toReview: 1 });
    expect(post.batchId).toEqual(expect.any(String));
    expect((await tasksOf(u.id))[0].dueAt).toEqual(lab.dueAt);
  });
});
