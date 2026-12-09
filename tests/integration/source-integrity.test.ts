/**
 * Source data must never quietly override what the student confirmed, and an outdated or partial
 * view of a source must never change or remove tasks. Each case reproduces a failure found in the
 * November 2026 audit.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import { startMockServer } from "../helpers/mock-server";
import * as s from "../../src/server/db/schema";
import { addWebSource, recoverInterruptedSyncs, runDueSyncs, runSync } from "../../src/server/services/integrations";
import { commitBatch, getBatch, updateItem } from "../../src/server/services/imports";
import { generateReminders } from "../../src/server/notifications/scheduler";
import { updateSettings } from "../../src/server/services/settings";
import { deleteAllTaskData } from "../../src/server/services/accounts";
import { encryptJson } from "../../src/server/security/crypto";
import type { DB } from "../../src/server/db/client";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>> | undefined;
const DAY = 86_400_000;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
});
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  await close();
});

const page = (body: string) => startMockServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(body);
});

describe("a date corrected in import review", () => {
  it("survives later syncs of the unchanged page, and a real change becomes a question", async () => {
    const u = await createUser(db);
    // "Never — always ask me": the page's item waits in Review, where the student corrects it.
    await updateSettings(db, u, { autoImportThreshold: 1 });
    let html = "<h1>CSE 100</h1><p>Homework 1 due December 12, 2026 at 5pm.</p>";
    srv = await startMockServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
    });
    const { integration, batchId } = await addWebSource(db, u, `${srv.url}/course`);
    const [row] = (await getBatch(db, u.id, batchId!)).items!;
    const corrected = "2026-12-15T01:00:00.000Z"; // Dec 14, 5 PM in Los Angeles
    await updateItem(db, u.id, batchId!, row.id, { dueAt: corrected, decision: "accepted" });
    await commitBatch(db, u.id, batchId!);
    const task = async () => (await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id)))[0];
    expect((await task()).dueAt!.toISOString()).toBe(corrected);

    const same = await runSync(db, integration.id, u.id, "auto");
    expect(same.status).toBe("ok");
    expect((await task()).dueAt!.toISOString()).toBe(corrected);
    expect(same.stats.conflicts).toBe(0);

    html = "<h1>CSE 100</h1><p>Homework 1 due December 13, 2026 at 5pm.</p>";
    const changed = await runSync(db, integration.id, u.id, "auto");
    expect(changed.stats.conflicts).toBe(1);
    expect((await task()).dueAt!.toISOString()).toBe(corrected);
    const conflicts = await db.select().from(s.taskConflicts).where(eq(s.taskConflicts.userId, u.id));
    expect(conflicts.map((c) => c.status)).toEqual(["pending"]);
  });

  it("an accepted item that wasn't edited still follows the page", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { autoImportThreshold: 1 });
    let html = "<h1>CSE 100</h1><p>Homework 1 due December 12, 2026 at 5pm.</p>";
    srv = await startMockServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
    });
    const { integration, batchId } = await addWebSource(db, u, `${srv.url}/course`);
    const [row] = (await getBatch(db, u.id, batchId!)).items!;
    await updateItem(db, u.id, batchId!, row.id, { decision: "accepted" });
    await commitBatch(db, u.id, batchId!);
    html = "<h1>CSE 100</h1><p>Homework 1 due December 13, 2026 at 5pm.</p>";
    await runSync(db, integration.id, u.id, "auto");
    const [t] = await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id));
    expect(t.dueAt!.toISOString()).toBe("2026-12-14T01:00:00.000Z");
  });
});

describe("Canvas removes an assignment's due date", () => {
  it("clears the date (no reminder for the old one) and takes a new date when Canvas sets one", async () => {
    const user = await createUser(db);
    const originallyDue = "2026-12-04T19:00:00.000Z";
    let due: string | null = originallyDue;
    let lock: string | null | undefined = "2026-12-05T19:00:00.000Z";
    srv = await startMockServer((req, res) => {
      const path = new URL(req.url!, srv!.url).pathname;
      const response = path.endsWith("/users/self") ? { id: "1", name: "Student" }
        : path.endsWith("/courses") ? [{ id: "1", name: "Course", course_code: "CSE 100" }]
        : path.endsWith("/assignments") ? [{ id: "9", name: "Homework 1", due_at: due, lock_at: lock, unlock_at: null, submission_types: ["online_upload"], html_url: `${srv!.url}/courses/1/assignments/9` }]
        : [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(response));
    });
    const [source] = await db.insert(s.integrations).values({ userId: user.id, kind: "canvas_api", label: "Canvas", status: "connected", config: { baseUrl: srv.url, mode: "token" }, secretEnc: encryptJson({ mode: "token", accessToken: "test-only" }) }).returning();
    expect((await runSync(db, source.id, user.id, "manual")).stats.created).toBe(1);

    const late = async () => (await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id)))[0].lateDueAt;
    expect((await late())?.toISOString()).toBe(lock);
    lock = undefined; // The field is absent from the JSON response.
    await runSync(db, source.id, user.id, "auto");
    expect((await late())?.toISOString()).toBe("2026-12-05T19:00:00.000Z");
    lock = null; // The instructor explicitly removed the late window.
    await runSync(db, source.id, user.id, "auto");
    expect(await late()).toBeNull();

    due = null;
    expect((await runSync(db, source.id, user.id, "auto")).status).toBe("ok");
    let [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
    expect(task.dueAt).toBeNull();
    expect(task.dateStatus).toBe("tbd");
    await updateSettings(db, user, { reminderOffsets: [60] });
    expect((await generateReminders(db, new Date(Date.parse(originallyDue) - 3_600_000))).reminders).toBe(0);
    const alerts = await db.select().from(s.notifications).where(eq(s.notifications.userId, user.id));
    expect(alerts.some((n) => /due date removed/i.test(n.title))).toBe(true);

    due = "2026-12-06T19:00:00.000Z";
    await runSync(db, source.id, user.id, "auto");
    [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
    expect(task.dueAt?.toISOString()).toBe(due);
  });

  it("a date the student set themselves stays when Canvas has none", async () => {
    const user = await createUser(db);
    let due: string | null = "2026-12-04T19:00:00.000Z";
    srv = await startMockServer((req, res) => {
      const path = new URL(req.url!, srv!.url).pathname;
      const response = path.endsWith("/users/self") ? { id: "1", name: "Student" }
        : path.endsWith("/courses") ? [{ id: "1", name: "Course", course_code: "CSE 100" }]
        : path.endsWith("/assignments") ? [{ id: "9", name: "Homework 1", due_at: due, lock_at: null, unlock_at: null, submission_types: ["online_upload"], html_url: `${srv!.url}/courses/1/assignments/9` }]
        : [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(response));
    });
    const [source] = await db.insert(s.integrations).values({ userId: user.id, kind: "canvas_api", label: "Canvas", status: "connected", config: { baseUrl: srv.url, mode: "token" }, secretEnc: encryptJson({ mode: "token", accessToken: "test-only" }) }).returning();
    await runSync(db, source.id, user.id, "manual");
    const [t] = await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
    const { updateTask } = await import("../../src/server/services/tasks");
    await updateTask(db, user.id, t.id, { dueAt: "2026-12-05T19:00:00.000Z" });
    due = null;
    await runSync(db, source.id, user.id, "auto");
    const [after] = await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
    expect(after.dueAt?.toISOString()).toBe("2026-12-05T19:00:00.000Z");
  });
});

describe("a Canvas feed that returns a different partial list each time", () => {
  it("never removes an assignment that one of the recent syncs still showed", async () => {
    const u = await createUser(db);
    let visible = [1, 2, 3, 4, 5, 6, 7, 8];
    const stamp = new Date(Date.now() + DAY * 3).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const feed = () => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Instructure//Canvas//EN", "X-WR-CALNAME:Canvas",
      ...visible.flatMap((n) => ["BEGIN:VEVENT", `UID:event-assignment-${n}`, `DTSTART:${stamp}`, `SUMMARY:Homework ${n} [CSE 100]`, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
    srv = await startMockServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/calendar" });
      res.end(feed());
    });
    const [i] = await db.insert(s.integrations).values({ userId: u.id, kind: "canvas_ics", label: "course", status: "connected", secretEnc: encryptJson({ url: `${srv.url}/feeds/calendars/synthetic.ics` }) }).returning();
    expect((await runSync(db, i.id, u.id, "manual")).stats.created).toBe(8);
    const read = async () => (await db.select().from(s.integrations).where(eq(s.integrations.id, i.id)))[0];

    visible = [1, 2];
    expect((await runSync(db, i.id, u.id, "auto")).stats.removed).toBe(0);
    const x = await read();
    await db.update(s.integrations).set({ cursor: { ...x.cursor, pendingRemoval: { ...(x.cursor.pendingRemoval as object), since: new Date(Date.now() - 7 * 3600_000).toISOString() } } }).where(eq(s.integrations.id, i.id));
    visible = [3, 4];
    expect((await runSync(db, i.id, u.id, "auto")).stats.removed).toBe(0);
    visible = [5, 6];
    await runSync(db, i.id, u.id, "auto");
    const gone = await db.select().from(s.tasks).where(and(eq(s.tasks.userId, u.id), eq(s.tasks.lifecycle, "removed_at_source")));
    // Only the two assignments that were missing from every one of those syncs, for hours.
    expect(gone.map((t) => t.title).sort()).toEqual(["Homework 7", "Homework 8"]);
  });
});

describe("a sync that outlived its lease", () => {
  it("cannot overwrite the newer sync's results when it finally returns", async () => {
    const user = await createUser(db);
    let slow = false;
    let entered!: () => void;
    let release!: () => void;
    const received = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    let day = "12";
    srv = await startMockServer(async (_req, res) => {
      const captured = day;
      if (slow) {
        slow = false;
        entered();
        await gate;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<p>Homework 1 due December ${captured}, 2026 at 5pm.</p>`);
    });
    const { integration, batchId } = await addWebSource(db, user, `${srv.url}/course`);
    expect(batchId).toBeNull();
    const readDue = async () => (await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id)))[0].dueAt!.toISOString();

    day = "13";
    slow = true;
    const old = runSync(db, integration.id, user.id, "manual");
    let oldResult: Awaited<typeof old> | undefined;
    try {
      await received;
      expect(await recoverInterruptedSyncs(db, new Date(Date.now() + 11 * 60_000))).toBe(1);
      day = "14";
      expect((await runSync(db, integration.id, user.id, "auto")).status).toBe("ok");
      expect(await readDue()).toBe("2026-12-15T01:00:00.000Z");
    } finally {
      release();
      oldResult = await old;
    }
    expect(oldResult.status).not.toBe("ok");
    expect(await readDue()).toBe("2026-12-15T01:00:00.000Z");
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
    expect(i.status).toBe("connected");
    expect(i.lastSyncStatus).toBe("ok");
  });
});

describe("scheduling after an interruption or a reset", () => {
  it("retries a website whose very first sync was interrupted", async () => {
    const u = await createUser(db);
    srv = await page("<h1>CSE 100</h1><p>Homework 1 due December 12, 2026 at 5pm.</p>");
    const [i] = await db.insert(s.integrations).values({
      userId: u.id, kind: "web", label: "Course", status: "syncing", autoSync: true,
      lockedUntil: new Date(Date.now() - 60_000), lastSyncedAt: null, lastSyncStatus: null, nextSyncAt: null,
      config: { url: `${srv.url}/course`, reviewed: false },
    }).returning();
    await recoverInterruptedSyncs(db);
    const [r] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect(r.nextSyncAt).toBeInstanceOf(Date);
    expect(await runDueSyncs(db)).toBe(1);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toHaveLength(1);
  });

  it("leaves it for a manual sync when the student chose manual-only syncing", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { syncIntervalMinutes: 0 });
    const [i] = await db.insert(s.integrations).values({
      userId: u.id, kind: "web", label: "Course", status: "syncing", autoSync: true,
      lockedUntil: new Date(Date.now() - 60_000), lastSyncedAt: null, nextSyncAt: null,
      config: { url: "https://example.invalid/course", reviewed: false },
    }).returning();
    await recoverInterruptedSyncs(db);
    const [r] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect([r.status, r.nextSyncAt]).toEqual(["connected", null]);
    expect(await runDueSyncs(db)).toBe(0);
  });

  it("'Delete all tasks' doesn't schedule syncs for a student who chose manual-only syncing", async () => {
    const u = await createUser(db);
    srv = await page("<p>Homework 1 due December 12, 2026 at 5pm.</p>");
    const [i] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "course", status: "connected", autoSync: true, config: { url: `${srv.url}/course`, reviewed: true } }).returning();
    await updateSettings(db, u, { syncIntervalMinutes: 0 });
    await deleteAllTaskData(db, u.id);
    const [r] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect(r.nextSyncAt).toBeNull();
    expect(await runDueSyncs(db)).toBe(0);
    expect(await db.select().from(s.importBatches).where(eq(s.importBatches.userId, u.id))).toHaveLength(0);
  });
});

describe("manual-only syncing and resets", () => {
  it("a failed sync isn't retried automatically for a student who syncs manually", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { syncIntervalMinutes: 0 });
    srv = await startMockServer((_req, res) => {
      res.writeHead(503);
      res.end("down");
    });
    const [i] = await db.insert(s.integrations).values({ userId: u.id, kind: "canvas_ics", label: "Canvas", status: "connected", secretEnc: encryptJson({ url: `${srv.url}/feeds/calendars/user_m.ics` }) }).returning();
    expect((await runSync(db, i.id, u.id, "manual")).status).toBe("error");
    const [r] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect(r.nextSyncAt).toBeNull();
  });

  it("switching back to automatic syncing also schedules a source that hasn't synced yet", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { syncIntervalMinutes: 0 });
    const [i] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "Course", status: "error", autoSync: true, lastSyncedAt: null, nextSyncAt: null, config: { url: "https://example.invalid/", reviewed: true } }).returning();
    await updateSettings(db, u, { syncIntervalMinutes: 60 });
    const [r] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect(r.nextSyncAt).toBeInstanceOf(Date);
  });

  it("'Delete all tasks' during a sync: the sync's results and old position don't come back", async () => {
    const user = await createUser(db);
    let slow = false;
    let entered!: () => void;
    let release!: () => void;
    const received = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    srv = await startMockServer(async (_req, res) => {
      if (slow) {
        slow = false;
        entered();
        await gate;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<p>Homework 1 due December 12, 2026 at 5pm.</p><p>Homework 2 due December 14, 2026 at 5pm.</p>");
    });
    const { integration } = await addWebSource(db, user, `${srv.url}/course`);
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id))).length).toBe(2);

    slow = true;
    const inFlight = runSync(db, integration.id, user.id, "manual");
    await received;
    await deleteAllTaskData(db, user.id);
    release();
    expect((await inFlight).status).not.toBe("ok");
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id))).toHaveLength(0);
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
    expect(i.cursor).toEqual({});
    // The page is read again like a new source: what it states clearly comes back on the next sync.
    expect(i.config.reviewed).toBe(true);
    expect(i.status).toBe("connected");
  });
});
