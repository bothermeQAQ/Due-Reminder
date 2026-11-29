import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createTestDb, createUser } from "../helpers/db";
import { startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { addWebSource, runSync } from "../../src/server/services/integrations";
import { commitBatch } from "../../src/server/services/imports";
import { encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>>;
let websiteAvailable = true;
let mode: "ok" | "down" | "reset" | "empty" = "ok";

beforeAll(async () => {
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
  ({ db, close } = await createTestDb());
  const feed = readFileSync("tests/fixtures/samples/canvas-feed.ics", "utf8");
  srv = await startMockServer((req, res) => {
    if (req.url === "/course") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(websiteAvailable
        ? "<h1>CSE 100</h1><p>Homework 1 due December 12, 2026 at 5pm.</p>"
        : "<h1>Scheduled maintenance</h1><p>Please return later.</p>");
    }
    if (mode === "down") {
      res.writeHead(503);
      return res.end("Service Unavailable");
    }
    if (mode === "empty") {
      // What a Canvas maintenance window can look like: a valid calendar with no events.
      res.writeHead(200, { "content-type": "text/calendar" });
      return res.end("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Instructure//Canvas//EN\r\nX-WR-CALNAME:Canvas\r\nEND:VCALENDAR\r\n");
    }
    if (mode === "reset") {
      res.writeHead(404);
      return res.end("not found");
    }
    res.writeHead(200, { "content-type": "text/calendar" });
    res.end(feed);
  });
});
afterAll(async () => {
  await srv.close();
  await close();
});

describe("Canvas feed outage and reset (scenario 9)", () => {
  it("keeps tasks, records the error, backs off, and recovers when the feed returns", async () => {
    const userId = (await createUser(db)).id;
    const [integ] = await db.insert(s.integrations).values({ userId, kind: "canvas_ics", label: "Canvas", status: "connected", secretEnc: encryptJson({ url: `${srv.url}/feeds/calendars/user_x.ics` }) }).returning();
    mode = "ok";
    expect((await runSync(db, integ.id, userId, "manual")).status).toBe("ok");
    const before = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(before.length).toBeGreaterThan(3);

    mode = "down";
    const r = await runSync(db, integ.id, userId, "auto");
    expect(r.status).toBe("error");
    let [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("error");
    expect(i.consecutiveFailures).toBe(1);
    expect(i.nextSyncAt!.getTime()).toBeGreaterThan(Date.now() + 10 * 60 * 1000); // backoff
    const during = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(during.length).toBe(before.length);
    expect(during.every((t) => t.lifecycle === "active")).toBe(true); // an outage is not a deletion

    mode = "ok";
    expect((await runSync(db, integ.id, userId, "manual")).status).toBe("ok");
    [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("connected");
    expect(i.consecutiveFailures).toBe(0);

    mode = "reset";
    await runSync(db, integ.id, userId, "auto");
    [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("authorization_required");
  });
});

describe("Canvas feed that suddenly comes back empty (HTTP 200)", () => {
  it("removes nothing on one bad sync, and only removes after the drop is confirmed over hours", async () => {
    const userId = (await createUser(db)).id;
    const [integ] = await db.insert(s.integrations).values({ userId, kind: "canvas_ics", label: "Canvas", status: "connected", secretEnc: encryptJson({ url: `${srv.url}/feeds/calendars/user_y.ics` }) }).returning();
    mode = "ok";
    await runSync(db, integ.id, userId, "manual");
    const active = async () => (await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).filter((t) => t.lifecycle === "active").length;
    const before = await active();
    expect(before).toBeGreaterThanOrEqual(5);
    const removalAlerts = async () => (await db.select().from(s.notifications).where(eq(s.notifications.userId, userId))).filter((n) => n.title.startsWith("Removed at source")).length;

    mode = "empty";
    try {
      for (let i = 0; i < 3; i++) {
        const r = await runSync(db, integ.id, userId, "auto");
        expect(r.status).toBe("ok");
        expect(r.stats.removed).toBe(0);
      }
      expect(await active()).toBe(before);
      expect(await removalAlerts()).toBe(0);
      let [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
      expect(i.lastError).toMatch(/suddenly missing/);
      // Same drop, still there hours later → now it's believed.
      const pending = i.cursor.pendingRemoval as { count: number; since: string; seen: number };
      await db.update(s.integrations).set({ cursor: { ...i.cursor, pendingRemoval: { ...pending, since: new Date(Date.now() - 7 * 3600_000).toISOString() } } }).where(eq(s.integrations.id, integ.id));
      const r = await runSync(db, integ.id, userId, "auto");
      expect(r.stats.removed).toBeGreaterThanOrEqual(5);
      [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
      expect(i.cursor.pendingRemoval).toBeUndefined();
    } finally {
      mode = "ok";
    }
  });

  it("a feed that recovers before confirmation clears the pending removal", async () => {
    const userId = (await createUser(db)).id;
    const [integ] = await db.insert(s.integrations).values({ userId, kind: "canvas_ics", label: "Canvas", status: "connected", secretEnc: encryptJson({ url: `${srv.url}/feeds/calendars/user_z.ics` }) }).returning();
    mode = "ok";
    await runSync(db, integ.id, userId, "manual");
    mode = "empty";
    await runSync(db, integ.id, userId, "auto");
    mode = "ok";
    await runSync(db, integ.id, userId, "auto");
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.cursor.pendingRemoval).toBeUndefined();
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).every((t) => t.lifecycle === "active")).toBe(true);
  });
});

describe("course website outage", () => {
  it("retains reviewed deadlines when a maintenance page returns HTTP 200", async () => {
    const user = await createUser(db);
    const url = `${srv.url}/course`;
    const { integration, batchId } = await addWebSource(db, user, url);
    expect(batchId).toBeTruthy();
    await commitBatch(db, user.id, batchId!);
    const [task] = await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
    expect(task.lifecycle).toBe("active");

    websiteAvailable = false;
    try {
      const result = await runSync(db, integration.id, user.id, "auto");
      expect(result).toMatchObject({ status: "ok", stats: { found: 0, removed: 0 } });
      const [source] = await db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
      expect(source.lastError).toContain("Previously imported tasks were kept");
      const [kept] = await db.select().from(s.tasks).where(eq(s.tasks.id, task.id));
      expect(kept.lifecycle).toBe("active");
      const [evidence] = await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, task.id));
      expect(evidence.removedAt).toBeNull();

      const firstRead = await addWebSource(db, await createUser(db), url);
      expect(firstRead.batchId).toBeNull();
      expect(firstRead.integration.lastError).toContain("No deadlines found");
      expect(firstRead.integration.lastError).not.toContain("Previously imported");
    } finally {
      websiteAvailable = true;
    }
    const recovered = await runSync(db, integration.id, user.id, "auto");
    expect(recovered).toMatchObject({ status: "ok", stats: { found: 1, created: 0 } });
  });
});
