/**
 * A sync interrupted by a restart/crash used to stay "syncing" forever: the scheduler only picked
 * "connected"/"error" sources, so the Canvas feed or course website silently stopped updating.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createTestDb, createUser } from "../helpers/db";
import { startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { recoverInterruptedSyncs, runDueSyncs, runSync, toIntegrationDTO } from "../../src/server/services/integrations";
import { tick } from "../../src/server/jobs/tick";
import { encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>>;
const MIN = 60_000;

beforeAll(async () => {
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
  ({ db, close } = await createTestDb());
  const feed = readFileSync("tests/fixtures/samples/canvas-feed.ics", "utf8");
  srv = await startMockServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/calendar" });
    res.end(feed);
  });
});
afterAll(async () => {
  await srv.close();
  await close();
});

async function interruptedFeed(opts: { lockedUntil: Date | null; autoSync?: boolean; lastSyncStatus?: string; nextSyncAt?: Date | null }) {
  const userId = (await createUser(db)).id;
  const now = Date.now();
  const [integ] = await db
    .insert(s.integrations)
    .values({
      userId,
      kind: "canvas_ics",
      label: "Canvas",
      status: "syncing",
      lockedUntil: opts.lockedUntil,
      autoSync: opts.autoSync ?? true,
      lastSyncStatus: opts.lastSyncStatus ?? "ok",
      lastSyncedAt: new Date(now - 120 * MIN),
      nextSyncAt: opts.nextSyncAt === undefined ? new Date(now - 60 * MIN) : opts.nextSyncAt,
      secretEnc: encryptJson({ url: `${srv.url}/feeds/calendars/user_x.ics` }),
    })
    .returning();
  const [run] = await db.insert(s.syncRuns).values({ userId, integrationId: integ.id, trigger: "auto", status: "running", startedAt: new Date(now - 20 * MIN) }).returning();
  return { userId, integ, run };
}

describe("syncs interrupted by a restart", () => {
  it("are recovered and run again on the next scheduler pass", async () => {
    const { userId, integ, run } = await interruptedFeed({ lockedUntil: new Date(Date.now() - MIN) });
    expect(await runDueSyncs(db)).toBeGreaterThanOrEqual(1);
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("connected");
    expect(i.lockedUntil).toBeNull();
    expect(i.lastSyncStatus).toBe("ok");
    expect(i.lastSyncedAt!.getTime()).toBeGreaterThan(Date.now() - MIN);
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).length).toBeGreaterThan(0);
    const [old] = await db.select().from(s.syncRuns).where(eq(s.syncRuns.id, run.id));
    expect(old.status).toBe("error");
    expect(old.error).toMatch(/Interrupted/);
  });

  it("work through the full background tick too (the worker or in-process scheduler after a restart)", async () => {
    const { integ } = await interruptedFeed({ lockedUntil: new Date(Date.now() - 5 * MIN) });
    const r = await tick(db, new Date());
    expect(r.ran).toBe(true);
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("connected");
    expect(i.lastSyncStatus).toBe("ok");
  });

  it("leave a sync that still holds its lease alone", async () => {
    const { integ } = await interruptedFeed({ lockedUntil: new Date(Date.now() + 5 * MIN) });
    await runDueSyncs(db);
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("syncing");
    expect((await runSync(db, integ.id, i.userId, "manual")).status).toBe("busy");
  });

  it("keep a previously failing source marked as failing, and respect automatic sync being off", async () => {
    const { integ } = await interruptedFeed({ lockedUntil: new Date(Date.now() - MIN), autoSync: false, lastSyncStatus: "error", nextSyncAt: null });
    expect(await recoverInterruptedSyncs(db)).toBeGreaterThanOrEqual(1);
    await runDueSyncs(db);
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(i.status).toBe("error");
    expect(i.nextSyncAt).toBeNull(); // not synced behind the user's back
    expect(i.lastError).toMatch(/interrupted/);
  });

  it("are never shown as “Syncing now…” once the lease has expired", async () => {
    const { integ } = await interruptedFeed({ lockedUntil: new Date(Date.now() - MIN) });
    const dto = toIntegrationDTO(integ);
    expect(dto.status).toBe("connected");
    expect(dto.lastError).toMatch(/interrupted/);
  });
});
