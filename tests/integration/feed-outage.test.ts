import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createTestDb, createUser } from "../helpers/db";
import { startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { runSync } from "../../src/server/services/integrations";
import { encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>>;
let mode: "ok" | "down" | "reset" = "ok";

beforeAll(async () => {
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
  ({ db, close } = await createTestDb());
  const feed = readFileSync("tests/fixtures/samples/canvas-feed.ics", "utf8");
  srv = await startMockServer((req, res) => {
    if (mode === "down") {
      res.writeHead(503);
      return res.end("Service Unavailable");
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
