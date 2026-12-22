import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { acquireLease, tick } from "../../src/server/jobs/tick";
import { sendEmail, sendPush } from "../../src/server/notifications/channels";
import { queueNotification } from "../../src/server/notifications/queue";
import { deliverPending, generateReminders } from "../../src/server/notifications/scheduler";
import { runDueSyncs } from "../../src/server/services/integrations";

vi.mock("../../src/server/notifications/channels", () => ({
  emailConfigured: () => true,
  sendEmail: vi.fn(),
  pushConfigured: () => true,
  sendPush: vi.fn(),
}));
vi.mock("../../src/server/services/integrations", () => ({ runDueSyncs: vi.fn() }));

let db: DB;
let close: () => Promise<void>;
const start = new Date("2030-01-02T12:00:00Z");
const deadline = new Date(start.getTime() + 30_000);

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(async () => {
  vi.useRealTimers();
  await close();
});

async function seed(count: number) {
  const { id: userId } = await createUser(db, undefined, { verified: true });
  await db.update(s.userSettings).set({
    channels: { inApp: true, email: true, push: false }, reminderOffsets: [15], digestEnabled: false, overdueAlerts: false,
  }).where(eq(s.userSettings.userId, userId));
  for (let i = 0; i < count; i++) {
    await db.insert(s.tasks).values({ userId, title: `Task ${i}`, normalizedTitle: `task ${i}`, dueAt: deadline });
  }
  return userId;
}

describe("notification jobs", () => {
  it("rolls back the notification if delivery insertion fails, leaving the same key retryable", async () => {
    const userId = await seed(0);
    const note = { kind: "reminder" as const, title: "Deadline", body: "Soon", dedupeKey: "retry" };
    await db.execute(sql`ALTER TABLE notification_deliveries ADD CONSTRAINT fail_insert CHECK (channel <> 'email')`);
    await expect(queueNotification(db, userId, note)).rejects.toThrow();
    expect(await db.select().from(s.notifications)).toHaveLength(0);
    await db.execute(sql`ALTER TABLE notification_deliveries DROP CONSTRAINT fail_insert`);
    expect(await queueNotification(db, userId, note)).not.toBeNull();
    expect(await queueNotification(db, userId, note)).toBeNull();
    expect(await db.select().from(s.notificationDeliveries)).toHaveLength(2);
  });

  it("does not create an already expired reminder after a slow sync", async () => {
    await seed(1);
    vi.mocked(runDueSyncs).mockImplementationOnce(async () => {
      vi.setSystemTime(deadline);
      return 1;
    });
    expect(await tick(db)).toMatchObject({ ran: true, reminders: 0, errors: [] });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("keeps notifications inside the transaction that created them", async () => {
    const userId = await seed(0);
    await expect(db.transaction(async (tx) => {
      await queueNotification(tx, userId, { kind: "change", title: "Changed", body: "New date", dedupeKey: "change" });
      throw new Error("Import cancelled");
    })).rejects.toThrow("Import cancelled");
    expect(await db.select().from(s.notifications)).toHaveLength(0);
    expect(await db.select().from(s.notificationDeliveries)).toHaveLength(0);
  });

  it("checks the time again when an earlier message took the rest of the window", async () => {
    await seed(2);
    expect((await generateReminders(db)).reminders).toBe(2);
    vi.mocked(sendEmail).mockImplementationOnce(async () => {
      vi.setSystemTime(deadline);
      return { messageId: "first" };
    });
    expect(await deliverPending(db)).toEqual({ sent: 1, skipped: 1, failed: 0 });
    expect(sendEmail).toHaveBeenCalledOnce();
  });

  it("stops pushing to additional devices once the deadline passes", async () => {
    const userId = await seed(1);
    await db.update(s.userSettings).set({ channels: { inApp: true, email: false, push: true } }).where(eq(s.userSettings.userId, userId));
    await db.insert(s.pushSubscriptions).values(["first", "second"].map(endpoint => ({ userId, endpoint, p256dh: "test", auth: "test" })));
    await generateReminders(db);
    vi.mocked(sendPush).mockImplementation(async () => {
      vi.setSystemTime(deadline);
      return "sent";
    });
    expect(await deliverPending(db)).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(sendPush).toHaveBeenCalledOnce();
  });

  it("does not mark a new owner's delivery when the old attempt finishes late", async () => {
    await seed(1);
    await generateReminders(db);
    const later = new Date(start.getTime() + 601_000);
    vi.mocked(sendEmail).mockImplementationOnce(async () => {
      vi.setSystemTime(later);
      await deliverPending(db);
      return { messageId: "old" };
    });
    await deliverPending(db);
    const [delivery] = await db.select().from(s.notificationDeliveries).where(eq(s.notificationDeliveries.channel, "email"));
    expect(delivery.status).toBe("skipped");
    expect(delivery.lastAttemptAt).toEqual(later);
  });

  it("does not release a newer worker's lease when an expired tick finishes", async () => {
    let renewed = false;
    vi.mocked(runDueSyncs).mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(start.getTime() + 301_000));
      renewed = await acquireLease(db, "tick", 300);
      return 0;
    });
    const result = await tick(db);
    expect(result).toMatchObject({ ran: true, errors: [] });
    expect(result.deliveries).toBeUndefined();
    expect(renewed).toBe(true);
    expect(await acquireLease(db, "tick", 300)).toBe(false);
  });
});
