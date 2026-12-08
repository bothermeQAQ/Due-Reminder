import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { getTaskDetail, listTasks, taskPatchSchema, updateTask, deleteTask, resolveConflict, listPendingConflicts } from "../../src/server/services/tasks";
import { importUpload, importText } from "../../src/server/services/uploads";
import { createBatch, commitBatch, getBatch, updateItem, setAllDecisions, routeCandidates } from "../../src/server/services/imports";
import { createDemoUser } from "../../src/server/services/demo";
import { generateReminders } from "../../src/server/notifications/scheduler";
import { getDashboard } from "../../src/server/services/dashboard";
import { deleteAccount, exportData, signup, login } from "../../src/server/services/accounts";
import { createTerm } from "../../src/server/services/settings";
import { ApiError } from "../../src/server/errors";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

const cand = (title: string, due: string, code = "DSC 190") => ({ sourceType: "canvas_ics" as const, externalId: `e-${title}`, title, type: "homework" as const, course: { code }, dueAt: due, dateStatus: "confirmed" as const, evidence: "x", confidence: 0.97 });

describe("user data isolation", () => {
  it("never shows, updates or deletes another user's tasks", async () => {
    const alice = await createUser(db, "alice@example.edu");
    const bob = await createUser(db, "bob@example.edu");
    const r = await ingestCandidates(db, alice.id, [cand("Homework 1", "2026-12-01T07:59:00Z")]);
    const aliceTask = r.results[0].taskId!;
    // Same external id from Bob's own feed must create Bob's own task (no cross-user merge).
    await ingestCandidates(db, bob.id, [cand("Homework 1", "2026-12-01T07:59:00Z")]);
    expect(await listTasks(db, bob.id, {})).toHaveLength(1);
    expect((await listTasks(db, bob.id, {}))[0].id).not.toBe(aliceTask);
    await expect(getTaskDetail(db, bob.id, aliceTask)).rejects.toBeInstanceOf(ApiError);
    await expect(updateTask(db, bob.id, aliceTask, { status: "done" })).rejects.toBeInstanceOf(ApiError);
    await expect(deleteTask(db, bob.id, aliceTask)).rejects.toBeInstanceOf(ApiError);
    const [still] = await db.select().from(s.tasks).where(eq(s.tasks.id, aliceTask));
    expect(still.status).toBe("open");
    expect(still.deletedAt).toBeNull();
    const exp = await exportData(db, bob.id);
    expect(exp.tasks.every((t) => t.userId === bob.id)).toBe(true);
    expect(JSON.stringify(exp)).not.toContain("secret_enc");
  });
});

it("places a cross-month exam on its start day and coursework on its due day", async () => {
  const user = await createUser(db, "calendar-range@example.edu");
  const startAt = "2026-12-30T18:00:00Z";
  const dueAt = "2027-01-05T18:00:00Z";
  await ingestCandidates(db, user.id, [
    { ...cand("Final exam", dueAt), type: "final", startAt },
    { ...cand("Project report", dueAt), startAt },
  ]);
  for (const [date, title] of [[startAt, "Final exam"], [dueAt, "Project report"]]) {
    const rows = await listTasks(db, user.id, { status: "all", from: date, to: date });
    expect(rows.map((row) => row.title)).toEqual([title]);
  }
});

describe("accounts", () => {
  it("signs up with a hashed password, rejects wrong passwords and duplicate emails", async () => {
    const u = await signup(db, { email: "Carol@Example.edu", password: "correct-horse-battery" });
    expect(u.passwordHash).toMatch(/^scrypt\$/);
    await expect(signup(db, { email: "carol@example.edu", password: "another-long-pass" })).rejects.toThrow(/already exists/);
    await expect(login(db, "carol@example.edu", "wrong-password!")).rejects.toThrow(/Incorrect/);
    expect((await login(db, "CAROL@example.edu", "correct-horse-battery")).id).toBe(u.id);
    await expect(signup(db, { email: "dan@example.edu", password: "short" })).rejects.toThrow(/at least 10/);
  });
  it("handles simultaneous signups for the same email as one account and one conflict", async () => {
    const input = { email: "same@example.edu", password: "correct-horse-battery" };
    const results = await Promise.allSettled([signup(db, input), signup(db, input)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    const settings = await db.select().from(s.userSettings).innerJoin(s.users, eq(s.users.id, s.userSettings.userId)).where(eq(s.users.email, input.email));
    expect(settings).toHaveLength(1);
  });

  it("deleting an account removes all its data", async () => {
    const u = await createUser(db, "erin@example.edu");
    await ingestCandidates(db, u.id, [cand("Homework 2", "2026-12-01T07:59:00Z")]);
    await deleteAccount(db, u.id);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toHaveLength(0);
    expect(await db.select().from(s.courses).where(eq(s.courses.userId, u.id))).toHaveLength(0);
  });
});

describe("import review flow", () => {
  it("reviews spreadsheet rows and a dated Piazza extension, then reminds once at the revised time", async () => {
    const user = await createUser(db);
    const sheet = { kind: "auto" as const, fileName: "course.csv", bytes: Buffer.from("Title,Due date,Time,Course\nHomework 4,2027-03-12,17:00,BIO 101") };
    const file = await importUpload(db, user, sheet);
    expect(await listTasks(db, user.id, {})).toHaveLength(0);
    expect((await commitBatch(db, user.id, file.batchId)).stats?.created).toBe(1);
    const replay = await importText(db, user, { kind: "spreadsheet", text: "Title\tDue date\tTime\tCourse\nHomework 4\t2027-03-12\t17:00\tBIO 101" });
    expect((await getBatch(db, user.id, replay.batchId)).items?.[0].previewAction).toBe("duplicate");
    const post = { kind: "class_post" as const, platform: "Piazza" as const, courseCode: "BIO 101", text: "Homework 4 is extended to tomorrow at 5 pm." };
    await expect(importText(db, user, post)).rejects.toThrow(/day the announcement/);
    const result = await importText(db, user, { ...post, referenceDate: "2027-03-14" });
    const [old] = await listTasks(db, user.id, {});
    expect(old.dueAt).toBe("2027-03-13T01:00:00.000Z");
    const batch = await getBatch(db, user.id, result.batchId);
    expect(Date.parse(batch.items![0].candidate.dueAt!)).toBe(Date.parse("2027-03-16T00:00:00Z"));
    await commitBatch(db, user.id, result.batchId);
    const all = await listTasks(db, user.id, {});
    expect(all).toHaveLength(1);
    expect(all[0].dueAt).toBe("2027-03-16T00:00:00.000Z");
    const detail = await getTaskDetail(db, user.id, old.id);
    expect(detail.sources.map(source => source.sourceLabel)).toEqual(expect.arrayContaining(["Piazza announcement", "Schedule: course.csv"]));
    const clock = new Date("2027-03-15T23:59:00Z");
    await generateReminders(db, clock);
    await generateReminders(db, clock);
    const alerts = await db.select().from(s.notifications).where(eq(s.notifications.userId, user.id));
    expect(alerts.filter(alert => alert.kind === "reminder" && alert.taskId === old.id)).toHaveLength(1);
  });
  it("scopes cancellation to the named task in a mixed announcement", async () => {
    const user = await createUser(db);
    await ingestCandidates(db, user.id, [cand("Homework 2", "2027-04-09T00:00:00Z"), cand("Homework 3", "2027-04-10T00:00:00Z")]);
    const post = await importText(db, user, { kind: "class_post", platform: "Microsoft Teams", courseCode: "DSC 190", referenceDate: "2027-04-06",
      text: "Homework 2 is cancelled. Homework 3 is extended to April 12 at 5 PM." });
    const batch = await getBatch(db, user.id, post.batchId);
    expect(batch.items?.map(i => [i.candidate.title, i.previewAction])).toEqual(expect.arrayContaining([["Homework 2", "cancel"], ["Homework 3", "update"]]));
  });

  it("refreshes a within-batch match after editing and commits separate identities", async () => {
    const user = await createUser(db, "review-match@example.edu");
    const first = cand("Homework 1", "2026-12-01T07:59:00Z");
    const second = { ...first, externalId: "different-source-item", title: "Homework 9", number: "9" };
    const id = await createBatch(db, user.id, { sourceType: "canvas_ics", label: "Test import", candidates: [first, second] });
    const row = (await getBatch(db, user.id, id)).items![1];
    await updateItem(db, user.id, id, row.id, { title: "Homework 1: Report" });
    const getRow = async () => (await getBatch(db, user.id, id)).items![1];
    expect(await getRow()).toMatchObject({ canSeparate: true, previewNote: expect.stringContaining(first.title) });
    await updateItem(db, user.id, id, row.id, { mergeInto: "new" });
    expect(await getRow()).toMatchObject({ keepSeparate: true, previewAction: "create" });
    await updateItem(db, user.id, id, row.id, { mergeInto: null });
    expect((await getRow()).canSeparate).toBe(true);
    await updateItem(db, user.id, id, row.id, { mergeInto: "new" });
    expect((await commitBatch(db, user.id, id)).stats?.created).toBe(2);
    expect(await getRow()).toMatchObject({ previewAction: "create", resultTaskId: expect.any(String) });
    await expect(setAllDecisions(db, user.id, id, "rejected")).rejects.toMatchObject({ status: 409 });
    expect((await ingestCandidates(db, user.id, [first, second])).stats.created).toBe(0);
    expect((await listTasks(db, user.id, {})).map(t => t.title).sort()).toEqual(["Homework 1", "Homework 1: Report"]);
    const [created] = (await listTasks(db, user.id, {})).filter(t => t.title === first.title);
    await updateTask(db, user.id, created.id, taskPatchSchema.parse({ title: "My first report" }));
    expect((await getTaskDetail(db, user.id, created.id)).type).toBe("homework");
    await ingestCandidates(db, user.id, [first]);
    expect((await getTaskDetail(db, user.id, created.id)).title).toBe("My first report");
  });

  it("routes a high-confidence website match to review and applies its saved split on resync", async () => {
    const user = await createUser(db);
    const original = cand("Final Project", "2026-12-05T07:59:00Z");
    await ingestCandidates(db, user.id, [original]);
    const site = { ...original, sourceType: "web" as const, externalId: "course-site-proposal", title: "Final Project Proposal" };
    const sync = () => routeCandidates(db, user.id, [site], { sourceType: "web", label: "Course schedule" });
    const first = await sync();
    expect(first).toMatchObject({ applied: 0, review: 1 });
    const [row] = (await getBatch(db, user.id, first.batchId!)).items!;
    expect(row).toMatchObject({ canSeparate: true, previewNote: expect.stringContaining("Final Project") });
    await updateItem(db, user.id, first.batchId!, row.id, { mergeInto: "new" });
    await commitBatch(db, user.id, first.batchId!);
    expect(await sync()).toMatchObject({ created: 0, review: 0 });
    expect(await listTasks(db, user.id, {})).toHaveLength(2);
  });

  it("uses a shared platform ID even if a split decision was saved earlier", async () => {
    const user = await createUser(db);
    const first = { ...cand("Homework 1", "2026-12-01T07:59:00Z"), crossKeys: ["canvas:example.edu:assignment:123"] };
    const second = { ...first, sourceType: "canvas_api" as const, externalId: "api-123" };
    await ingestCandidates(db, user.id, [first]);
    const id = await createBatch(db, user.id, { sourceType: "canvas_api", label: "Canvas", candidates: [second] });
    const [row] = (await getBatch(db, user.id, id)).items!;
    expect(row.canSeparate).toBe(false);
    await updateItem(db, user.id, id, row.id, { mergeInto: "new", decision: "accepted" });
    expect((await getBatch(db, user.id, id)).items![0].keepSeparate).toBe(false);
    expect((await commitBatch(db, user.id, id)).stats?.created).toBe(0);
  });

  it("syllabus PDF → review → edit → commit; re-importing the same PDF creates no duplicates", async () => {
    const u = await createUser(db, "frank@example.edu");
    await createTerm(db, u, { presetId: "ucsd-fa26" });
    const bytes = readFileSync("tests/fixtures/samples/syllabus.pdf");
    const r1 = await importUpload(db, u, { kind: "auto", fileName: "syllabus.pdf", bytes });
    let b = await getBatch(db, u.id, r1.batchId);
    expect(b.items!.length).toBeGreaterThan(5);
    const proposal = b.items!.find((i) => i.candidate.title === "Project Proposal")!;
    expect(proposal.candidate.dateStatus).toBe("week_only");
    // user fills in the missing date for the Week-5 item
    await updateItem(db, u.id, b.id, proposal.id, { dueAt: "2026-10-30T06:59:00Z" });
    const res = await commitBatch(db, u.id, b.id);
    expect(res.stats!.created).toBeGreaterThan(5);
    const tasks1 = await listTasks(db, u.id, { status: "all" });
    expect(tasks1.find((t) => t.title === "Project Proposal")?.dueAt).toBe("2026-10-30T06:59:00.000Z");
    const committedTitles = new Set(b.items!.filter((i) => i.decision === "accepted" || i.id === proposal.id).map((i) => i.candidate.title));
    const r2 = await importUpload(db, u, { kind: "auto", fileName: "syllabus-copy.pdf", bytes });
    expect(r2.duplicateOf).toBe(b.id);
    b = await getBatch(db, u.id, r2.batchId);
    // Everything imported the first time is recognised as already imported (or as a change to review).
    const again = b.items!.filter((i) => committedTitles.has(i.candidate.title));
    expect(again.length).toBe(committedTitles.size);
    expect(again.every((i) => i.previewAction !== "create")).toBe(true);
    // Items the user left unchecked last time are still offered, unchecked.
    expect(b.items!.filter((i) => i.previewAction === "create").every((i) => i.decision !== "accepted")).toBe(true);
    await commitBatch(db, u.id, b.id);
    expect((await listTasks(db, u.id, { status: "all" })).length).toBe(tasks1.length);
  });

  it("pasted email extension updates an existing task through review", async () => {
    const u = await createUser(db, "gina@example.edu");
    await ingestCandidates(db, u.id, [{ ...cand("Assignment 08", "2026-11-28T07:59:00Z"), type: "assignment" }]);
    const { batchId } = await importText(db, u, { kind: "email", text: readFileSync("tests/fixtures/emails/extension-with-quote.eml", "utf8") });
    const b = await getBatch(db, u.id, batchId);
    expect(b.items![0].previewAction).toBe("update");
    await commitBatch(db, u.id, batchId);
    const [t] = await listTasks(db, u.id, {});
    expect(t.dueAt).toBe("2026-11-30T07:59:00.000Z");
  });

  it("rejects unsupported and oversized uploads", async () => {
    const u = await createUser(db, "hank@example.edu");
    await expect(importUpload(db, u, { kind: "auto", fileName: "evil.exe", bytes: Buffer.from("MZ") })).rejects.toThrow(/Unsupported file type/);
    await expect(importUpload(db, u, { kind: "auto", fileName: "big.ics", bytes: Buffer.alloc(6 * 1024 * 1024) })).rejects.toThrow(/too large/);
  });
});

describe("conflict resolution", () => {
  it("lets the user accept a pending conflict", async () => {
    const u = await createUser(db, "ivy@example.edu");
    await ingestCandidates(db, u.id, [cand("Homework 4", "2026-12-01T07:59:00Z")]);
    await ingestCandidates(db, u.id, [{ ...cand("Homework 4", "2026-12-03T07:59:00Z"), sourceType: "syllabus_text", externalId: "syl-hw4", confidence: 0.85 }]);
    const [c] = await listPendingConflicts(db, u.id);
    expect(c.proposedValue).toBe("2026-12-03T07:59:00.000Z");
    await resolveConflict(db, u.id, c.id, true);
    const [t] = await listTasks(db, u.id, {});
    expect(t.dueAt).toBe("2026-12-03T07:59:00.000Z");
    const d = await getTaskDetail(db, u.id, t.id);
    expect(d.changes.some((x) => x.kind === "conflict_resolved")).toBe(true);
  });
});

describe("demo mode", () => {
  it("creates an isolated sandbox by running the real parsers on sample files", async () => {
    const demo = await createDemoUser(db);
    expect(demo.isDemo).toBe(true);
    expect(demo.demoExpiresAt).not.toBeNull();
    const tasks = await listTasks(db, demo.id, { status: "all" });
    expect(tasks.length).toBeGreaterThan(4);
    expect(tasks.every((t) => t.isDemo)).toBe(true);
    expect(new Set(tasks.map((t) => t.course?.code))).toEqual(new Set(["DATA 101", "STAT 202"]));
    // Gradescope sample merged into the Canvas sample (one Homework 3, with late due date & extension history);
    // the syllabus, added at once, restates the date the email replaced and joins it without a question.
    const hw3 = tasks.filter((t) => t.title === "Homework 3");
    expect(hw3).toHaveLength(1);
    const d = await getTaskDetail(db, demo.id, hw3[0].id);
    expect(d.sources.map((x) => x.sourceType).sort()).toEqual(["canvas_ics", "email_file", "gradescope_import", "syllabus_pdf"]);
    expect(d.conflicts.filter((c) => c.status === "pending")).toHaveLength(0);
    expect(d.changes.some((c) => c.field === "due_at" && c.sourceType === "email_file")).toBe(true);
    const dash = await getDashboard(db, demo);
    expect(dash.pendingReviewItems).toBeGreaterThan(0);
    expect(dash.recentChanges.length).toBeGreaterThan(0);
    const nextDue = new Date(Date.now() + 4 * 86400000).toISOString();
    await updateTask(db, demo.id, hw3[0].id, { dueAt: nextDue });
    const refreshed = await getDashboard(db, demo);
    const summary = refreshed.recentChanges.filter(c => c.taskId === hw3[0].id);
    expect(summary.filter(c => c.field === "due_at").map(c => c.newValue)).toEqual([nextDue]);
    expect(summary.filter(c => c.field === "late_due_at")).toHaveLength(1);
    const history = await getTaskDetail(db, demo.id, hw3[0].id);
    expect(history.changes.filter(c => c.field === "due_at").length).toBeGreaterThan(1);
  });
});
