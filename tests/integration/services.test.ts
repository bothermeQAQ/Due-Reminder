import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { getTaskDetail, listTasks, updateTask, deleteTask, resolveConflict, listPendingConflicts } from "../../src/server/services/tasks";
import { importUpload, importText } from "../../src/server/services/uploads";
import { commitBatch, getBatch, updateItem } from "../../src/server/services/imports";
import { createDemoUser } from "../../src/server/services/demo";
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

describe("accounts", () => {
  it("signs up with a hashed password, rejects wrong passwords and duplicate emails", async () => {
    const u = await signup(db, { email: "Carol@Example.edu", password: "correct-horse-battery" });
    expect(u.passwordHash).toMatch(/^scrypt\$/);
    await expect(signup(db, { email: "carol@example.edu", password: "another-long-pass" })).rejects.toThrow(/already exists/);
    await expect(login(db, "carol@example.edu", "wrong-password!")).rejects.toThrow(/Incorrect/);
    expect((await login(db, "CAROL@example.edu", "correct-horse-battery")).id).toBe(u.id);
    await expect(signup(db, { email: "dan@example.edu", password: "short" })).rejects.toThrow(/at least 10/);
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
    expect(tasks.every((t) => !t.course || t.course.code.startsWith("DEMO"))).toBe(true);
    // Gradescope sample merged into the Canvas sample (one Homework 3, with late due date & extension history)
    const hw3 = tasks.filter((t) => t.title === "Homework 3");
    expect(hw3).toHaveLength(1);
    const d = await getTaskDetail(db, demo.id, hw3[0].id);
    expect(d.sources.map((x) => x.sourceType).sort()).toEqual(["canvas_ics", "email_file", "gradescope_import"]);
    expect(d.changes.some((c) => c.field === "due_at" && c.sourceType === "email_file")).toBe(true);
    const dash = await getDashboard(db, demo);
    expect(dash.pendingReviewItems).toBeGreaterThan(0);
    expect(dash.recentChanges.length).toBeGreaterThan(0);
  });
});
