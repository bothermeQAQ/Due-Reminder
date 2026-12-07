/**
 * Weekly items imported for weeks the source excludes (by an earlier extractor, or before the course
 * posted the exclusion) are corrected on the next sync: an occurrence the page no longer gives is taken
 * off the list as removed at the source. A task the student created, or changed in any way but ticking
 * it done, is never touched.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import type { FetchedSource } from "../../src/server/adapters/web";
import { presetByName } from "../../src/server/core/terms";
import { addWebSource, runSync } from "../../src/server/services/integrations";
import { createManualTask, updateTask } from "../../src/server/services/tasks";

vi.mock("../../src/server/adapters/web", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/server/adapters/web")>();
  return { ...real, fetchSource: vi.fn() };
});
const { fetchSource } = await import("../../src/server/adapters/web");

const URL_ = "https://example.edu/dsc100/";
let page: string[] = [];
const fetched = (lines: string[]): FetchedSource => ({
  kind: "web",
  warnings: [],
  docs: [{ url: URL_, viewUrl: URL_, title: "DSC 100", lastModified: null, blocks: lines.map((text) => ({ text, kind: "paragraph" as const })), contentHash: createHash("sha256").update(lines.join("\n")).digest("hex") }],
});
vi.mocked(fetchSource).mockImplementation(async () => fetched(page));

let db: DB;
let close: () => Promise<void>;
beforeEach(async () => ({ db, close } = await createTestDb()));
afterEach(async () => close());

async function student() {
  const u = await createUser(db, undefined, { timezone: "America/Los_Angeles" });
  const { id: _id, schools: _schools, ...preset } = presetByName("Fall 2026")! as ReturnType<typeof presetByName> & { schools?: unknown };
  void _id;
  void _schools;
  const [t] = await db.insert(s.terms).values({ userId: u.id, ...preset }).returning();
  await db.update(s.userSettings).set({ currentTermId: t.id }).where(eq(s.userSettings.userId, u.id));
  return u;
}
const day = (d: Date | null) => d && new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }).format(d);

describe("weeks a course excludes, after its items were imported", () => {
  async function imported() {
    const u = await student();
    page = ["DSC 100 Fall 2026", "Homework is due every Tuesday at 9pm."];
    const r = await addWebSource(db, u, URL_);
    expect(r.error).toBeNull();
    const first = Object.fromEntries((await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).map((t) => [day(t.dueAt), t]));
    expect(Object.keys(first).sort()).toEqual(["Dec 1", "Nov 10", "Nov 17", "Nov 24", "Nov 3", "Oct 13", "Oct 20", "Oct 27", "Oct 6", "Sep 29"]);
    return { u, r, first };
  }
  const states = async (userId: string) => Object.fromEntries((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).map((t) => [t.id, t]));

  it("are removed on the next sync, except one the student changed", async () => {
    const { u, r, first } = await imported();
    await updateTask(db, u.id, first["Oct 27"].id, { dueAt: "2026-10-29T04:00:00.000Z" });
    await updateTask(db, u.id, first["Nov 17"].id, { status: "done" });
    page = ["DSC 100 Fall 2026", "Homework is due every Tuesday at 9pm, except Weeks 5 and 8."];
    const sync = await runSync(db, r.integration.id, u.id, "manual");
    expect(sync).toMatchObject({ status: "ok", stats: { removed: 1, created: 0 } });
    const after = await states(u.id);
    // Only ticked done: off the list, kept as removed at the source, never deleted.
    expect(after[first["Nov 17"].id]).toMatchObject({ lifecycle: "removed_at_source", deletedAt: null });
    // Moved by the student: kept as they left it.
    expect(after[first["Oct 27"].id]).toMatchObject({ lifecycle: "active", dueLockedByUser: true });
    expect(Object.values(after).filter((t) => t.lifecycle === "active")).toHaveLength(9);
  });

  it("are removed after the source keeps saying so when many go at once, and the student's stay", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-01T17:00:00Z"));
      const { u, r, first } = await imported();
      // The student moves one, writes a note on another, sets reminders on a third, and adds a task of their own.
      await updateTask(db, u.id, first["Oct 27"].id, { dueAt: "2026-10-29T04:00:00.000Z" });
      await updateTask(db, u.id, first["Nov 3"].id, { description: "Bring the dataset" });
      await updateTask(db, u.id, first["Nov 10"].id, { reminderOffsets: [60] });
      const [course] = await db.select().from(s.courses).where(eq(s.courses.userId, u.id));
      const mine = await createManualTask(db, u.id, { title: "Homework study group", type: "homework", courseId: course.id, dueAt: "2026-11-25T05:00:00.000Z" }, "America/Los_Angeles", false);

      // Five of ten weekly items gone at once: not trusted on one sync.
      page = ["DSC 100 Fall 2026", "Homework is due every Tuesday at 9pm, except Weeks 5, 6, 7, 8 and 9."];
      const one = await runSync(db, r.integration.id, u.id, "manual");
      expect(one.stats.removed).toBe(0);
      expect(Object.values(await states(u.id)).every((t) => t.lifecycle === "active")).toBe(true);
      for (const hours of [3, 7]) {
        vi.setSystemTime(new Date(Date.parse("2026-10-01T17:00:00Z") + hours * 3600_000));
        await runSync(db, r.integration.id, u.id, "manual");
      }
      const after = await states(u.id);
      // Untouched: removed at the source, never deleted.
      for (const d of ["Nov 17", "Nov 24"]) expect(after[first[d].id]).toMatchObject({ lifecycle: "removed_at_source", deletedAt: null });
      // Changed by the student, or the student's own: as they left them.
      expect(after[first["Oct 27"].id]).toMatchObject({ lifecycle: "active", dueLockedByUser: true });
      expect(after[first["Nov 3"].id]).toMatchObject({ lifecycle: "active", description: "Bring the dataset" });
      expect(after[first["Nov 10"].id]).toMatchObject({ lifecycle: "active", reminderOffsets: [60] });
      expect(after[mine]).toMatchObject({ lifecycle: "active", deletedAt: null });
      for (const d of ["Sep 29", "Oct 6", "Oct 13", "Oct 20", "Dec 1"]) expect(after[first[d].id].lifecycle).toBe("active");

      // Later syncs neither bring the removed ones back nor touch the student's.
      vi.setSystemTime(new Date("2026-10-02T17:00:00Z"));
      const later = await runSync(db, r.integration.id, u.id, "manual");
      expect(later.stats).toMatchObject({ created: 0, removed: 0, toReview: 0 });
      const active = await db.select().from(s.tasks).where(and(eq(s.tasks.userId, u.id), eq(s.tasks.lifecycle, "active")));
      expect(active).toHaveLength(9);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a task the source calls off, and asks instead when the student changed it", async () => {
    const u = await student();
    page = ["DSC 100 Fall 2026", "Project 1 is due Friday, November 6, 2026 at 5:00 PM.", "Project 2 is due Friday, November 13, 2026 at 5:00 PM."];
    const r = await addWebSource(db, u, URL_);
    const by = Object.fromEntries((await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).map((t) => [t.title, t]));
    await updateTask(db, u.id, by["Project 2"].id, { dueAt: "2026-11-15T01:00:00.000Z" });
    page = ["DSC 100 Fall 2026", "Project 1 (due Friday, November 6, 2026 at 5:00 PM) is cancelled.", "Project 2 (due Friday, November 13, 2026 at 5:00 PM) is cancelled."];
    await runSync(db, r.integration.id, u.id, "manual");
    const after = Object.fromEntries((await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).map((t) => [t.title, t]));
    expect(after["Project 1"].lifecycle).toBe("cancelled");
    expect(after["Project 2"].lifecycle).toBe("active");
    const conflicts = await db.select().from(s.taskConflicts).where(eq(s.taskConflicts.taskId, by["Project 2"].id));
    expect(conflicts.map((c) => [c.field, c.proposedValue])).toEqual([["lifecycle", "cancelled"]]);
  });

  it("never adds an item a page lists as cancelled", async () => {
    const u = await student();
    page = ["DSC 100 Fall 2026", "Project 1 is due Friday, November 6, 2026 at 5:00 PM.", "Project 2 (due Friday, November 13, 2026 at 5:00 PM) is cancelled.", "Class on Friday, November 20 is cancelled; Project 3 is due Friday, November 20, 2026 at 5:00 PM."];
    await addWebSource(db, u, URL_);
    const tasks = await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id));
    expect(tasks.map((t) => [t.title, t.lifecycle]).sort()).toEqual([["Project 1", "active"], ["Project 3", "active"]]);
  });
});
