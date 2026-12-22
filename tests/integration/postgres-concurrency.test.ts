/**
 * Concurrency on a real PostgreSQL server (audit D5). PGlite has a single connection, so the
 * concurrency test in notifications.test.ts could never interleave. This one creates a throwaway
 * database on a local Postgres, connects two independent pools (= two workers / two app instances)
 * and races them. It is skipped, with a message, when no local Postgres is reachable.
 *
 * Connection: PG_TEST_ADMIN_URL (default postgres://localhost:5432/postgres).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { SMTPServer } from "smtp-server";
import type { AddressInfo } from "node:net";
import { createPgDb, type DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { deliverPending, generateReminders } from "../../src/server/notifications/scheduler";
import { resetEmailTransport } from "../../src/server/notifications/channels";
import { createBatch, commitBatch } from "../../src/server/services/imports";
import { acquireLease, tick } from "../../src/server/jobs/tick";
import { addWebSource, recoverInterruptedSyncs, runSync } from "../../src/server/services/integrations";
import { signInWithIdentity, unlinkIdentity } from "../../src/server/services/sign-in";
import { deleteAllTaskData } from "../../src/server/services/accounts";
import { clientId, join, makeAdmin, seedRoom, seedSchool, student } from "../helpers/chat";
import { CHAT_RULES_VERSION } from "../../src/server/community/constants";
import { decideRequest } from "../../src/server/community/review";
import { requestAccess } from "../../src/server/community/rooms";
import { sendMessage } from "../../src/server/community/messages";
import { createInstitution } from "../../src/server/community/admin";
import { startMockServer } from "../helpers/mock-server";

/** A course page whose next response can be held back, to keep one sync in flight. */
async function slowPage(html: () => string) {
  let hold: { entered: () => void; gate: Promise<void> } | null = null;
  const srv = await startMockServer(async (_req, res) => {
    const body = html();
    if (hold) {
      const h = hold;
      hold = null;
      h.entered();
      await h.gate;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(body);
  });
  return {
    srv,
    /** The next request waits until `release()`; `entered` resolves once it has arrived. */
    holdNext() {
      let entered!: () => void;
      let release!: () => void;
      const arrived = new Promise<void>((r) => { entered = r; });
      const gate = new Promise<void>((r) => { release = r; });
      hold = { entered, gate };
      return { arrived, release };
    },
  };
}

const adminUrl = process.env.PG_TEST_ADMIN_URL ?? "postgres://localhost:5432/postgres";
const dbName = `due_reminder_test_${process.pid}_${Date.now().toString(36)}`;

async function reachable(): Promise<boolean> {
  const c = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
}

const available = await reachable();
if (!available) console.warn(`[postgres-concurrency] skipped: no PostgreSQL at ${adminUrl}`);

describe.runIf(available)("real PostgreSQL: two workers racing", () => {
  let a: { db: DB; pool: pg.Pool };
  let b: { db: DB; pool: pg.Pool };
  let smtp: SMTPServer;
  const mails: string[] = [];

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName}"`);
    await admin.end();
    const url = adminUrl.replace(/\/[^/]*$/, `/${dbName}`);
    a = createPgDb(url);
    b = createPgDb(url);
    await migrate(a.db as never, { migrationsFolder: "drizzle" });
    smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ["STARTTLS"],
      onData(stream, _session, cb) {
        let data = "";
        stream.on("data", (c) => (data += c));
        stream.on("end", () => {
          mails.push(data);
          cb();
        });
      },
    });
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = String((smtp.server.address() as AddressInfo).port);
    process.env.SMTP_FROM = "Due Reminder <noreply@localhost>";
    process.env.SMTP_IGNORE_TLS = "true";
    resetEmailTransport();
  });

  afterAll(async () => {
    await a?.pool.end();
    await b?.pool.end();
    await new Promise<void>((r) => smtp?.close(() => r()));
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("accepts one request, one review and one copy of a message across independent app instances", async () => {
    const school = await seedSchool(a.db, "Class concurrency", ["class.example.edu"]);
    const room = await seedRoom(a.db, school);
    const admin = await student(a.db, "reviewer@class.example.edu");
    await makeAdmin(a.db, admin);
    const user = await student(a.db, "alex@class.example.edu");
    const pools = [a.db, b.db];
    const requests = await Promise.allSettled(pools.map(db => requestAccess(db, user, room.id, join(CHAT_RULES_VERSION, "Alex"))));
    expect(requests.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(requests.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "already_pending" } });
    const [app] = await a.db.select().from(s.chatApplications).where(eq(s.chatApplications.roomId, room.id));
    const decisions = await Promise.allSettled(pools.map(db => decideRequest(db, admin, app.id, { action: "approve" })));
    expect(decisions.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(decisions.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "already_decided" } });
    const same = { clientId: clientId(), body: "Where are office hours?" };
    const messages = await Promise.all(pools.map(db => sendMessage(db, user, room.id, same)));
    expect(messages[0].id).toBe(messages[1].id);
    const duplicate = await Promise.allSettled(pools.map(db => sendMessage(db, user, room.id, { clientId: clientId(), body: "See you on Friday" })));
    expect(duplicate.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(duplicate.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "duplicate" } });
    expect(await a.db.select().from(s.chatMessages).where(eq(s.chatMessages.roomId, room.id))).toHaveLength(2);
    const schools = await Promise.allSettled(pools.map((db, i) => createInstitution(db, admin, { name: `Concurrent ${i}`, emailDomains: ["shared.example.edu"] })));
    expect(schools.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(schools.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "domain_taken" } });
  });

  it("allows only one new account when two signed identities claim the same school inbox", async () => {
    const email = "shared-inbox@example.edu";
    const identity = { provider: "google" as const, email, emailVerified: true, hostedDomain: "example.edu", isPrivateEmail: false };
    const result = await Promise.allSettled([
      signInWithIdentity(a.db, { ...identity, subject: "verified-a" }),
      signInWithIdentity(b.db, { ...identity, subject: "verified-b" }),
    ]);
    expect(result.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(result.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "account_exists" } });
    expect(await a.db.select().from(s.users).where(eq(s.users.email, email))).toHaveLength(1);
    expect(await a.db.select().from(s.userIdentities).where(eq(s.userIdentities.email, email))).toHaveLength(1);
  });

  it("keeps one login method when two devices unlink different providers", async () => {
    const [user] = await a.db.insert(s.users).values({ email: "methods@example.edu" }).returning();
    await a.db.insert(s.userIdentities).values(["google", "apple"].map(provider => ({
      userId: user.id, provider, subject: "unlink-race",
    })));
    const result = await Promise.allSettled([
      unlinkIdentity(a.db, user, "google"), unlinkIdentity(b.db, user, "apple"),
    ]);
    expect(result.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(result.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "last_method" } });
    expect(await b.db.select().from(s.userIdentities).where(eq(s.userIdentities.userId, user.id))).toHaveLength(1);
  });

  it("only one of many concurrent ticks holds the lease", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => acquireLease(i % 2 ? a.db : b.db, "race-test", 300)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("commits an import once when two tabs confirm it together", async () => {
    const [u] = await a.db.insert(s.users).values({ email: "review-race@example.edu" }).returning();
    const id = await createBatch(a.db, u.id, { sourceType: "web", label: "Course schedule", candidates: [{
      sourceType: "web", externalId: "course-site-hw1", title: "Homework 1", type: "homework",
      dateStatus: "tbd", evidence: "Homework 1", confidence: 0.9,
    }] });
    const results = await Promise.allSettled([commitBatch(a.db, u.id, id), commitBatch(b.db, u.id, id)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    expect(await a.db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toHaveLength(1);
  });

  it("two imports of a new course racing from two pools create it once", async () => {
    const item = (site: string, i: number) => ({
      sourceType: "web" as const, externalId: `${site}:${i}`, title: `Methodology Assignment ${i}`, type: "homework" as const,
      dateStatus: "confirmed" as const, dueAt: new Date(Date.UTC(2026, 9, 6 + 7 * i, 6, 59)).toISOString(), evidence: "due", confidence: 0.9,
      course: { code: "DSC CAPSTONE" },
    });
    for (let round = 0; round < 6; round++) {
      const [u] = await a.db.insert(s.users).values({ email: `course-race-${round}@example.edu` }).returning();
      await a.db.insert(s.userSettings).values({ userId: u.id });
      await Promise.all([
        ingestCandidates(a.db, u.id, [1, 2, 3].map((i) => item("site-a", i))),
        ingestCandidates(b.db, u.id, [4, 5, 6].map((i) => item("site-b", i))),
        ingestCandidates(round % 2 ? a.db : b.db, u.id, [7, 8].map((i) => item("site-c", i))),
      ]);
      const cs = await a.db.select().from(s.courses).where(eq(s.courses.userId, u.id));
      expect(cs).toHaveLength(1);
      expect(new Set((await a.db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).map((t) => t.courseId))).toEqual(new Set([cs[0].id]));
    }
  });

  it("parallel reminder generation and delivery from two pools: one reminder, one email", async () => {
    const [u] = await a.db.insert(s.users).values({ email: "race@example.edu", timezone: "America/Los_Angeles", emailVerifiedAt: new Date() }).returning();
    await a.db.insert(s.userSettings).values({ userId: u.id, channels: { inApp: true, email: true, push: false } });
    const now = new Date();
    const due = new Date(now.getTime() + 2 * 3600_000);
    const tasksToSeed = Array.from({ length: 12 }, (_, i) => ({
      sourceType: "canvas_ics" as const,
      externalId: `race-${i}`,
      title: `Homework ${i + 1}`,
      type: "homework" as const,
      course: { code: "DSC 190" },
      dueAt: due.toISOString(),
      dateStatus: "confirmed" as const,
      evidence: "x",
      confidence: 0.97,
    }));
    await ingestCandidates(a.db, u.id, tasksToSeed);

    // Bypass the tick lease on purpose: the per-notification dedupe key and the delivery claim must
    // hold on their own (e.g. a tick that outlived its lease while another started).
    await Promise.all([generateReminders(a.db, now), generateReminders(b.db, now), generateReminders(a.db, now), generateReminders(b.db, now)]);
    const reminders = await a.db.select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.kind, "reminder")));
    expect(reminders).toHaveLength(12);
    const deliveries = await a.db.select().from(s.notificationDeliveries).where(and(eq(s.notificationDeliveries.userId, u.id), eq(s.notificationDeliveries.channel, "email")));
    expect(deliveries).toHaveLength(12);

    const results = await Promise.all([deliverPending(a.db, now, 5), deliverPending(b.db, now, 5), deliverPending(a.db, now, 5), deliverPending(b.db, now, 5)]);
    const sent = results.reduce((n, r) => n + r.sent, 0);
    // Whatever is left after the race goes out on the next pass — still exactly once.
    const rest = await deliverPending(a.db, now, 100);
    expect(sent + rest.sent).toBe(12);
    expect(mails.filter((m) => /Subject: Due in 2 hours: Homework/.test(m))).toHaveLength(12);
    const after = await a.db.select({ status: s.notificationDeliveries.status }).from(s.notificationDeliveries).where(eq(s.notificationDeliveries.userId, u.id));
    expect(after.filter((d) => d.status === "sending" || d.status === "pending")).toHaveLength(0);
  });

  it("concurrent full ticks from two instances stay idempotent", async () => {
    const now = new Date();
    const r = await Promise.all([tick(a.db, now, { skipSyncs: true }), tick(b.db, now, { skipSyncs: true })]);
    expect(r.filter((x) => x.ran)).toHaveLength(1);
    const before = mails.length;
    await tick(b.db, new Date(now.getTime() + 1000), { skipSyncs: true }).catch(() => undefined);
    expect(mails.length).toBe(before); // nothing new to send
  });

  it("a sync that outlived its lease can't overwrite the newer sync made by another instance", async () => {
    process.env.DR_TEST_ALLOW_PRIVATE = "1";
    const [u] = await a.db.insert(s.users).values({ email: "lease-race@example.edu", timezone: "America/Los_Angeles" }).returning();
    await a.db.insert(s.userSettings).values({ userId: u.id });
    let day = "12";
    const page = await slowPage(() => `<p>Homework 1 due December ${day}, 2026 at 5pm.</p>`);
    try {
      const { integration, added } = await addWebSource(a.db, u, `${page.srv.url}/course`);
      expect(added).toBeGreaterThan(0);
      const due = async () => (await a.db.select().from(s.tasks).where(eq(s.tasks.userId, u.id)))[0].dueAt!.toISOString();

      day = "13";
      const held = page.holdNext();
      const old = runSync(a.db, integration.id, u.id, "manual"); // instance A, stuck fetching
      await held.arrived;
      expect(await recoverInterruptedSyncs(b.db, new Date(Date.now() + 11 * 60_000))).toBe(1);
      day = "14";
      expect((await runSync(b.db, integration.id, u.id, "auto")).status).toBe("ok"); // instance B
      held.release();
      expect((await old).status).toBe("busy");
      expect(await due()).toBe("2026-12-15T01:00:00.000Z");
    } finally {
      await page.srv.close();
    }
  });

  it("'Delete all tasks' on one instance while another is syncing leaves nothing behind", async () => {
    process.env.DR_TEST_ALLOW_PRIVATE = "1";
    const [u] = await a.db.insert(s.users).values({ email: "reset-race@example.edu", timezone: "America/Los_Angeles" }).returning();
    await a.db.insert(s.userSettings).values({ userId: u.id });
    const page = await slowPage(() => "<p>Homework 1 due December 12, 2026 at 5pm.</p><p>Homework 2 due December 14, 2026 at 5pm.</p>");
    try {
      const { integration, added } = await addWebSource(a.db, u, `${page.srv.url}/course`);
      expect(added).toBeGreaterThan(0);
      const held = page.holdNext();
      const inFlight = runSync(a.db, integration.id, u.id, "manual");
      await held.arrived;
      await deleteAllTaskData(b.db, u.id);
      held.release();
      expect((await inFlight).status).not.toBe("ok");
      expect(await a.db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toHaveLength(0);
      const [i] = await a.db.select().from(s.integrations).where(eq(s.integrations.id, integration.id));
      expect(i.cursor).toEqual({});
    } finally {
      await page.srv.close();
    }
  });
});
