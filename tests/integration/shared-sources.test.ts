/**
 * Shared course intelligence, end to end with the real database, sync and review code. Fetching is
 * replaced by recorded pages (no network); semantic extraction uses the test-only mock provider.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import type { FetchedSource, WebDocument } from "../../src/server/adapters/web";
import { addWebSource, disconnectIntegration, runSync } from "../../src/server/services/integrations";
import { commitBatch } from "../../src/server/services/imports";
import { createTerm } from "../../src/server/services/settings";
import { shareableUrl } from "../../src/server/intelligence/public-sources";
import { cleanupIntelligence, ensureRun, processSemanticQueue } from "../../src/server/intelligence/service";
import { registerMockProvider, type MockSemanticProvider } from "../../src/server/intelligence/mock-provider";
import { semanticConfig, unregisterSemanticProvider } from "../../src/server/intelligence/provider";
import { CONTRACT_VERSION } from "../../src/server/intelligence/versions";

vi.mock("../../src/server/adapters/web", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/server/adapters/web")>();
  return { ...real, fetchSource: vi.fn() };
});
const { fetchSource } = await import("../../src/server/adapters/web");

const pages = new Map<string, () => FetchedSource>();
let fetches = 0;
vi.mocked(fetchSource).mockImplementation(async (url: string) => {
  const page = pages.get(url);
  if (!page) throw new Error(`No recorded page for ${url}`);
  fetches++;
  return page();
});

const doc = (url: string, lines: string[]): WebDocument => ({
  url,
  viewUrl: url,
  title: lines[0],
  blocks: lines.map((text, i) => (i === 0 ? { text, kind: "heading" as const, level: 1 } : { text, kind: "paragraph" as const })),
  contentHash: createHash("sha256").update(lines.join("\n")).digest("hex"),
  lastModified: null,
});
const web = (url: string, lines: string[]) => () => ({ docs: [doc(url, lines)], warnings: [], kind: "web" as const });

let db: DB;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDb());
  pages.clear();
  fetches = 0;
});
afterEach(async () => close());

async function accept(userId: string, batchId: string) {
  await db.update(s.importItems).set({ decision: "accepted" }).where(eq(s.importItems.batchId, batchId));
  await commitBatch(db, userId, batchId);
}
const pendingItems = async (userId: string) =>
  (await db
    .select({ c: s.importItems.candidate })
    .from(s.importItems)
    .innerJoin(s.importBatches, eq(s.importBatches.id, s.importItems.batchId))
    .where(and(eq(s.importItems.userId, userId), eq(s.importBatches.status, "pending_review")))).map((r) => r.c as { title: string; dueAt?: string; extractor?: string; confidence: number; externalId: string });

const COURSE = "https://courses.example.edu/cs101/";
const FALL = ["CS 101: Introduction to Computing — Fall 2026", "Homework 1 is due Friday, October 16, 2026 at 11:59 PM.", "The peer review is due two days after Homework 1, at 5:00 PM."];

describe("which links may be shared", () => {
  it("shares public pages under one canonical address", () => {
    expect(shareableUrl("https://Courses.Example.edu/cs101/?utm_source=x#week-3")).toBe("https://courses.example.edu/cs101");
    expect(shareableUrl("https://github.com/DSC-Courses/DSC190-Tools-2026-FA/blob/main/SYLLABUS.md")).toBe("https://github.com/dsc-courses/dsc190-tools-2026-fa/blob/main/SYLLABUS.md");
    expect(shareableUrl("https://dsc-capstone.org/2026-27/")).toBe("https://dsc-capstone.org/2026-27");
  });

  it("keeps links that work as keys private", () => {
    for (const url of [
      "https://courses.example.edu/cs101/?token=abc",
      "https://courses.example.edu/feed?k=Zx81kfP0aa92LmQe7cVb51Tq",
      "https://student:secret@courses.example.edu/cs101/",
      "https://docs.google.com/spreadsheets/d/1AbC/edit",
      "https://docs.google.com/document/d/1AbC/edit",
      "https://canvas.instructure.com/courses/1",
      "http://127.0.0.1:3000/course",
      "http://intranet/course",
      "ftp://courses.example.edu/cs101",
    ])
      expect(shareableUrl(url), url).toBeNull();
    expect(shareableUrl("https://courses.example.edu/cs101/", { sheet: true })).toBeNull();
  });
});

describe("a public page followed by several students", () => {
  it("is fetched once per window and stored once per distinct content", async () => {
    pages.set(COURSE, web(COURSE, FALL));
    const [a, b] = [await createUser(db), await createUser(db)];
    const ia = (await addWebSource(db, a, COURSE)).integration.id;
    const ib = (await addWebSource(db, b, COURSE)).integration.id;
    // Connecting is the student's own action: each one fetches.
    expect(fetches).toBe(2);
    const sources = await db.select().from(s.publicSources);
    expect(sources).toHaveLength(1);
    const linked = await db.select({ p: s.integrations.publicSourceId }).from(s.integrations);
    expect(linked.map((r) => r.p)).toEqual([sources[0].id, sources[0].id]);
    expect(await db.select().from(s.sourceVersions)).toHaveLength(1);

    // Automatic syncs within the window reuse the stored copy.
    const r1 = await runSync(db, ia, a.id, "auto");
    const r2 = await runSync(db, ib, b.id, "auto");
    expect(fetches).toBe(2);
    expect(r1.stats.reused).toBe(1);
    expect(r2.status).toBe("ok");

    // Once the copy is older than the window, the next automatic sync fetches and stores the new content.
    pages.set(COURSE, web(COURSE, [...FALL, "Homework 2 is due Friday, October 23, 2026 at 11:59 PM."]));
    await db.update(s.publicSources).set({ lastFetchedAt: new Date(Date.now() - 30 * 60_000) });
    await runSync(db, ib, b.id, "auto");
    expect(fetches).toBe(3);
    expect(await db.select().from(s.sourceVersions)).toHaveLength(2);

    // Sync now always reads the page; the same content adds no version.
    await runSync(db, ia, a.id, "manual");
    expect(fetches).toBe(4);
    expect(await db.select().from(s.sourceVersions)).toHaveLength(2);
    // Course and term found in the page give the source its offering.
    const [offering] = await db.select().from(s.courseOfferings);
    expect(offering).toMatchObject({ courseCode: "CS 101", termName: "Fall 2026" });
  });

  it("stores nothing shared for a private link", async () => {
    const url = `${COURSE}?token=Zx81kfP0aa92LmQe7cVb51Tq`;
    pages.set(url, web(url, FALL));
    const u = await createUser(db);
    const { integration } = await addWebSource(db, u, url);
    const [row] = await db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
    expect(row.publicSourceId).toBeNull();
    expect(await db.select().from(s.publicSources)).toHaveLength(0);
    expect(await db.select().from(s.sourceVersions)).toHaveLength(0);
  });

  it("goes back to Review when the page moves on to another term, and changes nothing until then", async () => {
    pages.set(COURSE, web(COURSE, FALL.slice(0, 2)));
    const u = await createUser(db);
    // What the page states clearly is added on the first sync.
    const { integration } = await addWebSource(db, u, COURSE);
    const [hw] = await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id));
    expect(hw.dueAt?.toISOString()).toBe("2026-10-17T06:59:00.000Z");

    pages.set(COURSE, web(COURSE, ["CS 101: Introduction to Computing — Winter 2027", "Homework 1 is due Friday, January 15, 2027 at 11:59 PM."]));
    const r = await runSync(db, integration.id, u.id, "manual");
    expect(r.warnings?.[0]).toBe("This page now shows Winter 2027.");
    const [after] = await db.select().from(s.tasks).where(eq(s.tasks.id, hw.id));
    expect(after.dueAt?.toISOString()).toBe("2026-10-17T06:59:00.000Z");
    expect(after.lifecycle).toBe("active");
    const [integ] = await db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
    expect(integ.config.reviewed).toBe(false);
    // Still waiting for the student on the next sync.
    await runSync(db, integration.id, u.id, "manual");
    const [still] = await db.select().from(s.tasks).where(eq(s.tasks.id, hw.id));
    expect(still.dueAt?.toISOString()).toBe("2026-10-17T06:59:00.000Z");
    // Fall and Winter are separate offerings.
    expect((await db.select().from(s.courseOfferings)).map((o) => o.termName).sort()).toEqual(["Fall 2026", "Winter 2027"]);
  });
});

describe("semantic reading of a public page (test-only mock provider)", () => {
  const ENV = { SEMANTIC_EXTRACTION_ENABLED: "true", SEMANTIC_PROVIDER: "mock", SEMANTIC_MODEL: "mock-model", SEMANTIC_ALLOW_MOCK: "true" };
  const saved: Record<string, string | undefined> = {};
  let mock: MockSemanticProvider;
  const output = {
    contractVersion: CONTRACT_VERSION,
    obligations: [
      { id: "h1", title: "Homework 1", kind: "homework", requirement: "required", status: "explicit", precision: "datetime", schedule: { type: "point", due: { date: "2026-10-16", time: "23:59", timeBasis: "stated" } }, evidence: [{ document: "D1", quote: "Homework 1 is due Friday, October 16, 2026 at 11:59 PM." }] },
      { id: "pr", title: "Peer review", kind: "assignment", requirement: "required", status: "derived", precision: "datetime", schedule: { type: "relative", to: "h1", offsetDays: 2, time: "17:00", timeBasis: "stated" }, evidence: [{ document: "D1", quote: "The peer review is due two days after Homework 1, at 5:00 PM." }] },
    ],
  };
  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    mock = registerMockProvider({ steps: [{ kind: "success", output, usage: { inputTokens: 1500, outputTokens: 400 } }] });
  });
  afterEach(() => {
    for (const k of Object.keys(ENV)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    unregisterSemanticProvider("mock");
  });
  const aiOn = async () => {
    const u = await createUser(db);
    await db.update(s.userSettings).set({ allowAiProcessing: true }).where(eq(s.userSettings.userId, u.id));
    return u;
  };

  it.each(["revoke", "disconnect"])("checks the requesting subscription again after %s", async (action) => {
    pages.set(COURSE, web(COURSE, FALL));
    const owner = await aiOn();
    const other = await createUser(db);
    const { integration } = await addWebSource(db, owner, COURSE);
    await addWebSource(db, other, COURSE);
    if (action === "revoke") await db.update(s.userSettings).set({ allowAiProcessing: false }).where(eq(s.userSettings.userId, owner.id));
    else await disconnectIntegration(db, owner.id, integration.id, false);
    await processSemanticQueue(db);
    expect(mock.requests).toHaveLength(0);
    expect(await db.select().from(s.publicSources)).toHaveLength(1);
  });

  it("stops a retry when consent is revoked during backoff", async () => {
    mock = registerMockProvider({ steps: [{ kind: "rate_limited" }, { kind: "success", output }] });
    pages.set(COURSE, web(COURSE, FALL));
    const owner = await aiOn();
    await addWebSource(db, owner, COURSE);
    await processSemanticQueue(db, new Date(), {
      config: { ...semanticConfig(), requestsPerMinute: 1000 },
      sleep: async () => {
        await db.update(s.userSettings).set({ allowAiProcessing: false }).where(eq(s.userSettings.userId, owner.id));
      },
    });
    expect(mock.requests).toHaveLength(1);
    expect((await db.select().from(s.extractionRuns))[0].errorKind).toBe("cancelled");
  });

  it("keeps a page that redirects to a link-shared document out of shared versions", async () => {
    pages.set(COURSE, web("https://docs.google.com/document/d/example/edit", FALL));
    await addWebSource(db, await aiOn(), COURSE);
    expect(await db.select().from(s.sourceVersions)).toEqual([]);
    expect(await db.select().from(s.extractionRuns)).toEqual([]);
  });

  it("is queued, runs once in the background, and is reused for every student who allows it", async () => {
    pages.set(COURSE, web(COURSE, FALL));
    const a = await aiOn();
    const { integration } = await addWebSource(db, a, COURSE);
    // The sync itself never waits on the provider.
    expect(mock.requests).toHaveLength(0);
    const [queued] = await db.select().from(s.extractionRuns);
    expect(queued).toMatchObject({ scope: "public", status: "pending", extractor: "semantic", provider: "mock", model: "mock-model", userId: null });
    expect(queued.sourceVersionId).not.toBeNull();

    const before = new Date();
    expect(await processSemanticQueue(db, new Date(), { sleep: async () => {} })).toBe(1);
    expect(mock.requests).toHaveLength(1);
    const [done] = await db.select().from(s.extractionRuns);
    expect(done).toMatchObject({ status: "succeeded", attempts: 1 });
    expect(done.usage).toMatchObject({ inputTokens: 1500, outputTokens: 400, costUsd: null });
    expect((await db.select().from(s.sourceObligations).where(eq(s.sourceObligations.runId, done.id))).map((o) => o.title).sort()).toEqual(["Homework 1", "Peer review"]);
    // Subscribers sync soon to pick it up.
    const [integ] = await db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
    expect(integ.nextSyncAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(integ.nextSyncAt!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);

    // The next sync suggests what only the semantic reading found, for review.
    await runSync(db, integration.id, a.id, "auto");
    const suggested = (await pendingItems(a.id)).find((c) => c.title === "Peer review");
    expect(suggested).toMatchObject({ extractor: "semantic", dueAt: "2026-10-19T00:00:00Z" });
    expect(suggested!.confidence).toBeLessThanOrEqual(0.6);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, a.id))).toHaveLength(1);

    // Another student with AI help on gets the stored reading at once; the provider isn't called again.
    const b = await aiOn();
    await addWebSource(db, b, COURSE);
    // What the rules and the reading both state is added; what only the reading found waits for review.
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, b.id))).map((t) => t.title)).toEqual(["Homework 1"]);
    expect((await pendingItems(b.id)).map((c) => c.title)).toEqual(["Peer review"]);
    expect(mock.requests).toHaveLength(1);
    // A student who didn't turn AI help on gets the rule-based results only.
    const c = await createUser(db);
    await addWebSource(db, c, COURSE);
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, c.id))).map((t) => t.title)).toEqual(["Homework 1"]);
    expect(await pendingItems(c.id)).toEqual([]);
    expect(mock.requests).toHaveLength(1);
  });

  it("keeps items from an earlier reading while the current content waits for its own", async () => {
    pages.set(COURSE, web(COURSE, FALL));
    const a = await aiOn();
    const { integration } = await addWebSource(db, a, COURSE);
    await processSemanticQueue(db, new Date(), { sleep: async () => {} });
    await runSync(db, integration.id, a.id, "manual");
    const [review] = await db.select().from(s.importBatches).where(and(eq(s.importBatches.userId, a.id), eq(s.importBatches.status, "pending_review")));
    await accept(a.id, review.id);
    const [peer] = await db.select().from(s.tasks).where(and(eq(s.tasks.userId, a.id), eq(s.tasks.title, "Peer review")));
    expect(peer).toBeDefined();

    // New content: its reading is queued, not done. The peer review must not look deleted.
    pages.set(COURSE, web(COURSE, [...FALL, "Homework 2 is due Friday, October 23, 2026 at 11:59 PM."]));
    await runSync(db, integration.id, a.id, "manual");
    const [still] = await db.select().from(s.tasks).where(eq(s.tasks.id, peer.id));
    expect(still.lifecycle).toBe("active");
    const live = await db.select().from(s.taskSources).where(and(eq(s.taskSources.taskId, peer.id), isNull(s.taskSources.removedAt)));
    expect(live).toHaveLength(1);
    expect(await db.select().from(s.extractionRuns).where(eq(s.extractionRuns.status, "pending"))).toHaveLength(1);
    // The new reading records what changed since the last one (the scripted reading is the same).
    await processSemanticQueue(db, new Date(), { sleep: async () => {} });
    const [second] = await db.select().from(s.extractionRuns).where(eq(s.extractionRuns.sourceVersionId, (await db.select().from(s.publicSources))[0].currentVersionId!));
    expect((second.result as { changes?: unknown }).changes).toEqual({ added: [], removed: [], changed: [], unchanged: 2 });
    // Retention keeps everything current.
    await cleanupIntelligence(db);
    expect(await db.select().from(s.extractionRuns)).toHaveLength(2);
  });

  it("leads the sync once it succeeds, and never removes a task only the rules found", async () => {
    pages.set(COURSE, web(COURSE, [...FALL, "The midterm exam is Thursday, October 22, 2026 at 7:00 PM."]));
    const a = await aiOn();
    const { integration } = await addWebSource(db, a, COURSE);
    const tasks = async () => (await db.select().from(s.tasks).where(eq(s.tasks.userId, a.id))).map((t) => [t.title, t.lifecycle]).sort();
    expect(await tasks()).toEqual([["Homework 1", "active"], ["Midterm Exam", "active"]]);

    // The scripted reading has Homework 1 and the peer review, not the midterm.
    await processSemanticQueue(db, new Date(), { sleep: async () => {} });
    await runSync(db, integration.id, a.id, "manual");
    expect(await tasks()).toEqual([["Homework 1", "active"], ["Midterm Exam", "active"]]);
    const live = await db.select().from(s.taskSources).where(and(eq(s.taskSources.userId, a.id), isNull(s.taskSources.removedAt)));
    expect(live).toHaveLength(2);
    // Homework 1, found by both, is one item; only the peer review waits for review.
    expect((await pendingItems(a.id)).map((c) => c.title)).toEqual(["Peer review"]);
  });

  it("never reuses a failed reading, and tries it again only after a day", async () => {
    const t0 = new Date("2026-10-01T12:00:00Z");
    const input = { scope: "public" as const, contentHash: "h", context: { timezone: "America/Los_Angeles", term: null } };
    const run = await ensureRun(db, input, semanticConfig(), t0);
    await db.update(s.extractionRuns).set({ status: "skipped", errorKind: "budget", attempts: 4, finishedAt: t0 }).where(eq(s.extractionRuns.id, run.id));
    const later = (h: number) => new Date(t0.getTime() + h * 3600_000);
    expect(await ensureRun(db, input, semanticConfig(), later(23))).toMatchObject({ id: run.id, status: "skipped" });
    expect(await ensureRun(db, input, semanticConfig(), later(24))).toMatchObject({ id: run.id, status: "pending", attempts: 0, errorKind: null });
  });

  it("does nothing in the sample workspace", async () => {
    pages.set(COURSE, web(COURSE, FALL));
    const demo = await createUser(db, undefined, { isDemo: true });
    await db.update(s.userSettings).set({ allowAiProcessing: true }).where(eq(s.userSettings.userId, demo.id));
    await addWebSource(db, demo, COURSE);
    expect(await db.select().from(s.extractionRuns)).toHaveLength(0);
  });
});

describe("students who already follow a course when the extractor improves", () => {
  async function followedBefore(url: string, kind: "github" | "web", term: boolean) {
    const u = await createUser(db);
    if (term) await createTerm(db, u, { presetId: "ucsd-fa26" });
    const [integ] = await db
      .insert(s.integrations)
      .values({ userId: u.id, kind: "web", label: "Course", status: "connected", config: { url, course: null, reviewed: true } })
      .returning();
    return { u, integ };
  }
  /** A task and its source as the extractor at commit 41c3c01 stored them. */
  async function storedBefore(userId: string, integrationId: string, sourceType: "github" | "web", item: { externalId: string; title: string; type: string; dueAt: string; allDay: boolean; dateStatus: string }) {
    const [task] = await db
      .insert(s.tasks)
      .values({ userId, title: item.title, normalizedTitle: item.title.toLowerCase(), type: item.type, dueAt: new Date(item.dueAt), allDay: item.allDay, dateStatus: item.dateStatus, confidence: 0.6, timezone: "America/Los_Angeles" })
      .returning();
    const [src] = await db
      .insert(s.taskSources)
      .values({ taskId: task.id, userId, sourceType, externalId: item.externalId, integrationId, confidence: 0.6, observedDueAt: new Date(item.dueAt), observedTitle: item.title })
      .returning();
    await db.update(s.tasks).set({ dueSourceId: src.id }).where(eq(s.tasks.id, task.id));
    return task;
  }
  const snapshot = (id: string) => JSON.parse(readFileSync(`bench/cases/${id}/source.json`, "utf8")) as { url: string; kind: "github" | "web"; repoName?: string; docs: WebDocument[] };

  it("DSC 190: the quiz they imported becomes Quiz 1 at its real time, not a removed task and a new one", async () => {
    const snap = snapshot("ucsd-dsc190-fa26");
    pages.set(snap.url, () => ({ docs: snap.docs, warnings: [], repoName: snap.repoName, kind: "github" }));
    const { u, integ } = await followedBefore(snap.url, "github", true);
    const quiz = await storedBefore(u.id, integ.id, "github", { externalId: "https://github.com/dsc-courses/dsc190-tools-2026-fa/blob/main/SYLLABUS.md:quiz", title: "Quiz", type: "quiz", dueAt: "2026-10-03T06:59:00Z", allDay: true, dateStatus: "time_assumed" });

    const r = await runSync(db, integ.id, u.id, "manual");
    expect(r.status).toBe("ok");
    const [after] = await db.select().from(s.tasks).where(eq(s.tasks.id, quiz.id));
    expect(after).toMatchObject({ title: "Quiz 1", lifecycle: "active", allDay: false });
    expect(after.dueAt?.toISOString()).toBe("2026-10-02T23:00:00.000Z");
    const sources = await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, quiz.id));
    expect(sources.map((x) => [x.externalId.split("SYLLABUS.md")[1], !!x.removedAt])).toEqual([[":quiz:series:n1", false]]);
    // No other task is called Quiz or Quiz 1.
    const quizzes = (await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).filter((t) => /^quiz( 1)?$/i.test(t.title));
    expect(quizzes).toHaveLength(1);
    expect(await db.select().from(s.tasks).where(and(eq(s.tasks.userId, u.id), eq(s.tasks.lifecycle, "removed_at_source")))).toHaveLength(0);
  });

  it("DSC 180A: a fuller title and a renumbered duplicate keep the student's tasks; the old duplicate goes", async () => {
    const snap = snapshot("ucsd-dsc180a-fa26");
    pages.set(snap.url, () => ({ docs: snap.docs, warnings: [], kind: "web" }));
    const { u, integ } = await followedBefore(snap.url, "web", true);
    const p = "https://dsc-capstone.org/2026-27/";
    const report = await storedBefore(u.id, integ.id, "web", { externalId: `${p}:project report`, title: "Project Report", type: "project", dueAt: "2026-11-07T07:59:00Z", allDay: true, dateStatus: "time_assumed" });
    const dup = await storedBefore(u.id, integ.id, "web", { externalId: `${p}:report`, title: "Report", type: "paper", dueAt: "2026-11-07T07:59:00Z", allDay: true, dateStatus: "time_assumed" });
    const project = await storedBefore(u.id, integ.id, "web", { externalId: `${p}:project#3`, title: "Project", type: "project", dueAt: "2026-12-05T07:59:00Z", allDay: true, dateStatus: "time_assumed" });

    expect((await runSync(db, integ.id, u.id, "manual")).status).toBe("ok");
    const key = async (taskId: string) => (await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, taskId))).map((x) => [x.externalId.replace(p, ""), !!x.removedAt]);
    expect(await key(report.id)).toEqual([[":project report checkpoint", false]]);
    expect(await key(project.id)).toEqual([[":project#2", false]]);
    const [r1] = await db.select().from(s.tasks).where(eq(s.tasks.id, report.id));
    const [r2] = await db.select().from(s.tasks).where(eq(s.tasks.id, project.id));
    expect([r1.lifecycle, r2.lifecycle]).toEqual(["active", "active"]);
    // "Report" was the old extractor's duplicate of the same deadline: it is the one that goes.
    const [d] = await db.select().from(s.tasks).where(eq(s.tasks.id, dup.id));
    expect(d.lifecycle).toBe("removed_at_source");
  });
});
