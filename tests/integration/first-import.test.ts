/**
 * Adding a course website or repository routes its items from the first sync, like every other
 * source: what the rules read becomes tasks in its course at once, date-only and derived weekly
 * items included, and only exceptions wait in Review. Items the student leaves out when they confirm
 * a review stay out on later syncs. A page that names another term than the student's goes to Review
 * whole. Real snapshots: DSC 190 (GitHub) and DSC 180A (course website).
 */
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import type { FetchedSource } from "../../src/server/adapters/web";
import type { Candidate } from "../../src/server/core/types";
import { presetByName } from "../../src/server/core/terms";
import { addWebSource, runSync } from "../../src/server/services/integrations";
import { commitBatch, getBatch, routeCandidates, updateItem } from "../../src/server/services/imports";
import { importText } from "../../src/server/services/uploads";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { loadTaskDTOs } from "../../src/server/services/tasks";

vi.mock("../../src/server/adapters/web", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/server/adapters/web")>();
  return { ...real, fetchSource: vi.fn() };
});
const { fetchSource } = await import("../../src/server/adapters/web");

const DSC190 = "https://github.com/dsc-courses/dsc190-tools-2026-fa";
const DSC180A = "https://dsc-capstone.org/2026-27/";
const snapshot = (id: string) => JSON.parse(readFileSync(`bench/cases/${id}/source.json`, "utf8")) as FetchedSource;
const pages: Record<string, FetchedSource> = { [DSC190]: snapshot("ucsd-dsc190-fa26"), [DSC180A]: snapshot("ucsd-dsc180a-fa26") };
vi.mocked(fetchSource).mockImplementation(async (url: string) => {
  const page = pages[url];
  if (!page) throw new Error(`No recorded page for ${url}`);
  return { ...page, warnings: [] };
});

let db: DB;
let close: () => Promise<void>;
beforeEach(async () => ({ db, close } = await createTestDb()));
afterEach(async () => close());

async function student(termName = "Fall 2026", timezone?: string) {
  const u = await createUser(db, undefined, { timezone });
  const { id: _id, schools: _schools, ...preset } = presetByName(termName)! as ReturnType<typeof presetByName> & { schools?: unknown };
  void _id;
  void _schools;
  const [t] = await db.insert(s.terms).values({ userId: u.id, ...preset }).returning();
  await db.update(s.userSettings).set({ currentTermId: t.id }).where(eq(s.userSettings.userId, u.id));
  return u;
}
const tasksOf = (userId: string) => db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
const pendingBatches = (userId: string) => db.select().from(s.importBatches).where(and(eq(s.importBatches.userId, userId), eq(s.importBatches.status, "pending_review")));
const local = (d: Date | null) => d && new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);

describe("the first sync of a course source", () => {
  it.each([
    ["DSC 190", DSC190, "DSC 190"],
    ["DSC 180A", DSC180A, "DSC 180AB"],
  ])("adds %s's clear deadlines to its course and keeps only the uncertain ones for Review", async (_name, url, code) => {
    const u = await student();
    const r = await addWebSource(db, u, url);
    expect(r.error).toBeNull();
    const tasks = await tasksOf(u.id);
    const review = r.batchId ? (await getBatch(db, u.id, r.batchId)).items! : [];
    expect(r.added).toBe(tasks.length);
    expect(r.toReview).toBe(review.length);
    expect(r.added + r.toReview).toBe(r.found);
    expect(r.added).toBeGreaterThan(0);
    // Added: confident rule-based items, in their course. Waiting: only items below the student's threshold.
    expect(tasks.every((t) => t.confidence >= 0.8)).toBe(true);
    expect(review.every((i) => i.candidate.confidence < 0.8)).toBe(true);
    const [course] = await db.select().from(s.courses).where(eq(s.courses.userId, u.id));
    expect(course.code).toBe(code);
    expect(tasks.every((t) => t.courseId === course.id)).toBe(true);
    // The source is trusted from now on, and the student got one summary, not a notification per task.
    const [integ] = await db.select().from(s.integrations).where(eq(s.integrations.id, r.integration.id));
    expect(integ.config.reviewed).toBe(true);
    const notes = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.kind, "new_task")));
    expect(notes).toHaveLength(1);
  });

  it("keeps each date exactly as the source states it", async () => {
    const u = await student();
    const r = await addWebSource(db, u, DSC190);
    const by = Object.fromEntries((await tasksOf(u.id)).map((t) => [t.title, t]));
    // A stated time stays that time, across the end of daylight saving time.
    expect(by["Assignment 01"]).toMatchObject({ allDay: false, dateStatus: "confirmed" });
    expect(local(by["Assignment 01"].dueAt)).toBe("Oct 6, 11:59 PM");
    expect(local(by["Assignment 05: GitHub Actions and Pre-commit Hooks"].dueAt)).toBe("Nov 3, 11:59 PM");
    // The eight weekly quizzes the repository bounds are added, and so is the Final Project, a day
    // without a time: date-only, late deadline included, with no time made up. Nothing waits in Review.
    expect(Object.keys(by).filter((t) => t.startsWith("Quiz"))).toHaveLength(8);
    expect(r).toMatchObject({ toReview: 0, batchId: null });
    expect(by["Final Project"]).toMatchObject({ allDay: true, dateStatus: "time_assumed", lateAllDay: true, timezone: "America/Los_Angeles" });
    expect(local(by["Final Project"].dueAt)).toBe("Dec 9, 11:59 PM");
  });

  it("reads the page in the course's time zone, wherever the student is", async () => {
    // A UCSD student whose own zone is New York: the site's 11:59 PM is still 11:59 PM in San Diego.
    const u = await student("Fall 2026", "America/New_York");
    await addWebSource(db, u, DSC190);
    const by = Object.fromEntries((await tasksOf(u.id)).map((t) => [t.title, t]));
    expect(local(by["Assignment 01"].dueAt)).toBe("Oct 6, 11:59 PM");
    expect(by["Assignment 01"].timezone).toBe("America/Los_Angeles");
    // A date-only deadline keeps its day where the course is.
    expect(by["Final Project"].timezone).toBe("America/Los_Angeles");
    expect(local(by["Final Project"].dueAt)).toBe("Dec 9, 11:59 PM");
  });

  it("a page that names another term goes to Review whole, and stays there until the student looks", async () => {
    const u = await student("Winter 2027");
    const r = await addWebSource(db, u, DSC190);
    expect(r.added).toBe(0);
    expect(r.toReview).toBe(r.found);
    expect(await tasksOf(u.id)).toHaveLength(0);
    expect(r.integration.lastError).toContain("This page shows Fall 2026.");
    const again = await runSync(db, r.integration.id, u.id, "manual");
    expect(again.stats.applied).toBe(0);
    expect(await tasksOf(u.id)).toHaveLength(0);
    // Confirming the review trusts the page again.
    await commitBatch(db, u.id, r.batchId!);
    const [integ] = await db.select().from(s.integrations).where(eq(s.integrations.id, r.integration.id));
    expect(integ.config.reviewed).toBe(true);
  });

  it("a source still waiting for its first review from before keeps waiting", async () => {
    const u = await student();
    const [integ] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "DSC 190", status: "connected", lastSyncedAt: new Date(), config: { url: DSC190, course: null, reviewed: false } }).returning();
    const r = await runSync(db, integ.id, u.id, "manual");
    expect(r.stats.applied).toBe(0);
    expect(await tasksOf(u.id)).toHaveLength(0);
  });
});

describe("a pasted syllabus", () => {
  it("is read in the course's time zone too", async () => {
    const u = await student("Fall 2026", "Asia/Shanghai");
    const { batchId } = await importText(db, u, { kind: "syllabus", courseCode: "DSC 190", text: "Homework 1 is due Tuesday, October 6, 2026 at 11:59 PM." });
    const [hw] = (await getBatch(db, u.id, batchId)).items!;
    expect(hw.candidate.timezone).toBe("America/Los_Angeles");
    expect(local(new Date(hw.candidate.dueAt!))).toBe("Oct 6, 11:59 PM");
  });
});

describe("tasks read in the student's zone before", () => {
  it("move to the course's zone on the next sync without an alert, and a real change still alerts", async () => {
    const u = await student("Fall 2026", "America/New_York");
    const item = (over: Partial<Candidate>): Candidate => ({ sourceType: "github", externalId: "gh:dsc190:a01", title: "Assignment 01", type: "assignment", course: { code: "DSC 190" }, dateStatus: "confirmed", evidence: "Due Tuesday, October 6 at 11:59 PM", confidence: 0.9, extractor: "rules", ...over }) as Candidate;
    const project = (over: Partial<Candidate>) => item({ externalId: "gh:dsc190:fp", title: "Final Project", type: "project", allDay: true, dateStatus: "time_assumed", evidence: "Due: Wednesday, December 9", ...over });
    // As stored before: 11:59 PM and the end of Dec 9 in New York.
    await ingestCandidates(db, u.id, [item({ dueAt: "2026-10-07T03:59:00.000Z", timezone: "America/New_York" }), project({ dueAt: "2026-12-10T04:59:00.000Z", timezone: "America/New_York" })], { notify: true });
    // The same words read in San Diego.
    await ingestCandidates(db, u.id, [item({ dueAt: "2026-10-07T06:59:00.000Z", timezone: "America/Los_Angeles" }), project({ dueAt: "2026-12-10T07:59:00.000Z", timezone: "America/Los_Angeles" })], { notify: true });
    const by = Object.fromEntries((await tasksOf(u.id)).map((t) => [t.title, t]));
    expect(local(by["Assignment 01"].dueAt)).toBe("Oct 6, 11:59 PM");
    expect(by["Final Project"]).toMatchObject({ allDay: true, timezone: "America/Los_Angeles" });
    expect(by["Final Project"].dueAt?.toISOString()).toBe("2026-12-10T07:59:00.000Z");
    const alerts = () => db.select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.kind, "change")));
    const moved = async () => (await loadTaskDTOs(db, u.id)).filter((t) => t.recentChange).map((t) => t.title);
    expect(await alerts()).toHaveLength(0);
    expect(await moved()).toEqual([]);
    // The course moves the deadline: that is news.
    await ingestCandidates(db, u.id, [item({ dueAt: "2026-10-09T06:59:00.000Z", timezone: "America/Los_Angeles" })], { notify: true });
    expect((await alerts()).map((n) => n.title)).toEqual(["Deadline extended: Assignment 01"]);
    expect(await moved()).toEqual(["Assignment 01"]);
  });
});

describe("after the student confirms a review", () => {
  it("items they left unticked don't come back on later syncs, and nothing is duplicated", async () => {
    // A student who reviews everything, and leaves two weekly items out.
    const u = await student();
    await db.update(s.userSettings).set({ autoImportThreshold: 1 }).where(eq(s.userSettings.userId, u.id));
    const r = await addWebSource(db, u, DSC180A);
    expect(r.added).toBe(0);
    for (const i of (await getBatch(db, u.id, r.batchId!)).items!.filter((i) => i.candidate.title.startsWith("Participation Assignment (")).slice(0, 2)) {
      await updateItem(db, u.id, r.batchId!, i.id, { decision: "rejected" });
    }
    const items = (await getBatch(db, u.id, r.batchId!)).items!;
    const unticked = items.filter((i) => i.decision !== "accepted");
    expect(unticked).toHaveLength(2);
    await commitBatch(db, u.id, r.batchId!);
    const count = (await tasksOf(u.id)).length;
    expect(count).toBe(r.added + items.length - unticked.length);

    for (let i = 0; i < 2; i++) {
      const sync = await runSync(db, r.integration.id, u.id, "manual");
      expect(sync).toMatchObject({ status: "ok", stats: { toReview: 0, created: 0 } });
    }
    expect(await pendingBatches(u.id)).toHaveLength(0);
    expect(await tasksOf(u.id)).toHaveLength(count);
  });

  it("an unticked item that changes at the source is asked about again", async () => {
    const u = await createUser(db);
    const [integ] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "site", status: "connected", config: { url: "https://example.edu/", reviewed: true } }).returning();
    const item = (due: string): Candidate => ({ sourceType: "web", externalId: "web:pa", title: "Participation Assignment (Oct 11)", type: "assignment", course: { code: "DSC 180A" }, dueAt: due, dateStatus: "derived", evidence: "Due each Sunday", confidence: 0.45, extractor: "rules" }) as Candidate;
    const first = await routeCandidates(db, u.id, [item("2026-10-12T06:59:00.000Z")], { integrationId: integ.id, sourceType: "web", label: "site" });
    await commitBatch(db, u.id, first.batchId!);
    expect((await routeCandidates(db, u.id, [item("2026-10-12T06:59:00.000Z")], { integrationId: integ.id, sourceType: "web", label: "site" })).batchId).toBeNull();
    expect((await routeCandidates(db, u.id, [item("2026-10-19T06:59:00.000Z")], { integrationId: integ.id, sourceType: "web", label: "site" })).batchId).toBeTruthy();
  });

  it("an unticked item read again in the course's zone is not asked about again", async () => {
    const u = await createUser(db, undefined, { timezone: "America/New_York" });
    const [integ] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "site", status: "connected", config: { url: "https://example.edu/", reviewed: true } }).returning();
    const quiz = (dueAt: string, timezone: string): Candidate => ({ sourceType: "github", externalId: "gh:quiz-1", title: "Quiz 1", type: "quiz", course: { code: "DSC 190" }, dueAt, timezone, dateStatus: "derived", evidence: "The first quiz is on Friday, October 2.", confidence: 0.75, extractor: "rules" }) as Candidate;
    const route = (c: Candidate) => routeCandidates(db, u.id, [c], { integrationId: integ.id, sourceType: "github", label: "site" });
    const first = await route(quiz("2026-10-02T20:00:00.000Z", "America/New_York")); // 4 PM in New York
    await updateItem(db, u.id, first.batchId!, (await getBatch(db, u.id, first.batchId!)).items![0].id, { decision: "rejected" });
    await commitBatch(db, u.id, first.batchId!);
    expect((await route(quiz("2026-10-02T23:00:00.000Z", "America/Los_Angeles"))).batchId).toBeNull(); // 4 PM in San Diego
    expect((await route(quiz("2026-10-09T23:00:00.000Z", "America/Los_Angeles"))).batchId).toBeTruthy();
  });
});
