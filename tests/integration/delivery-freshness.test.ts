/**
 * What reaches the student must match the task as it is now: a queued email is re-checked at send
 * time, the digest covers exams, and "Today" (or a calendar export) means the same day everywhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { Settings } from "luxon";
import { createTestDb, createUser } from "../helpers/db";
import * as s from "../../src/server/db/schema";
import { deliverPending, generateDigests, generateReminders } from "../../src/server/notifications/scheduler";
import { updateSettings } from "../../src/server/services/settings";
import { updateTask } from "../../src/server/services/tasks";
import { getDashboard } from "../../src/server/services/dashboard";
import { dueParts } from "../../src/lib/tasks";
import { sendEmail } from "../../src/server/notifications/channels";
import type { DB } from "../../src/server/db/client";

vi.mock("../../src/server/notifications/channels", () => ({
  emailConfigured: () => true,
  sendEmail: vi.fn(),
  pushConfigured: () => false,
  sendPush: vi.fn(),
}));

let db: DB;
let close: () => Promise<void>;
const DAY = 86_400_000;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  vi.clearAllMocks();
});
afterEach(async () => {
  await close();
});

describe("a queued email reminder", () => {
  const setup = async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { channels: { inApp: true, email: true, push: false }, reminderOffsets: [60] });
    const now = new Date("2026-12-03T12:00:00Z");
    const dueAt = new Date(now.getTime() + 3_600_000);
    const [t] = await db.insert(s.tasks).values({ userId: u.id, title: "Test deadline", normalizedTitle: "test deadline", type: "homework", dueAt }).returning();
    expect((await generateReminders(db, now)).reminders).toBe(1);
    return { u, t, now, dueAt };
  };

  it("is sent when nothing changed", async () => {
    const { now } = await setup();
    expect((await deliverPending(db, new Date(now.getTime() + 60_000))).sent).toBe(1);
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toContain("Due in 59 min");
  });

  it("delivers only the current reminder after a backlog", async () => {
    const { now, u } = await setup();
    await updateSettings(db, u, { reminderOffsets: [60, 15] });
    const later = new Date(now.getTime() + 50 * 60_000);
    expect((await generateReminders(db, later)).reminders).toBe(1);
    expect(await deliverPending(db, later)).toMatchObject({ sent: 1, skipped: 1 });
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toContain("Due in 10 min");
  });

  it("is dropped when the deadline was extended before it went out", async () => {
    const { u, t, now, dueAt } = await setup();
    await updateTask(db, u.id, t.id, { dueAt: new Date(dueAt.getTime() + DAY * 2).toISOString() });
    const r = await deliverPending(db, new Date(now.getTime() + 60_000));
    expect(r).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("is dropped when email notifications were turned off before it went out", async () => {
    const { u, now } = await setup();
    await updateSettings(db, u, { channels: { inApp: true, email: false, push: false } });
    expect((await deliverPending(db, new Date(now.getTime() + 60_000))).sent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("is dropped when it would arrive after the deadline (e.g. after server downtime)", async () => {
    const { now } = await setup();
    expect((await deliverPending(db, new Date(now.getTime() + 2 * 3_600_000))).sent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("is dropped when the student removed that reminder time", async () => {
    const { u, now } = await setup();
    await updateSettings(db, u, { reminderOffsets: [1440] });
    expect((await deliverPending(db, new Date(now.getTime() + 60_000))).sent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("daily digest", () => {
  it("lists tomorrow's exam that only has a start time", async () => {
    const u = await createUser(db, undefined, { timezone: "UTC" });
    const now = new Date("2026-12-03T12:00:00Z");
    await updateSettings(db, u, { digestEnabled: true, digestHour: 8, reminderOffsets: [1440] });
    await db.insert(s.tasks).values({ userId: u.id, title: "Midterm", normalizedTitle: "midterm", type: "exam", startAt: new Date(now.getTime() + DAY), endAt: new Date(now.getTime() + DAY + 3_600_000) });
    expect(await generateDigests(db, now)).toBe(1);
    const [n] = await db.select().from(s.notifications).where(eq(s.notifications.kind, "digest"));
    expect(n.body).toContain("Midterm");
  });
});

describe("the Today list across time zones", () => {
  it("contains a date-only deadline that is labelled Today", async () => {
    const fixed = Date.parse("2026-12-05T06:00:00Z"); // Dec 5, 3 PM in Tokyo
    const previous = Settings.now;
    Settings.now = () => fixed;
    try {
      const u = await createUser(db, undefined, { timezone: "Asia/Tokyo" });
      // "Due Dec 5" from a Los Angeles course (end of Dec 5 there).
      await db.insert(s.tasks).values({ userId: u.id, title: "Date only", normalizedTitle: "date only", dueAt: new Date("2026-12-06T07:59:00Z"), allDay: true, timezone: "America/Los_Angeles" });
      const d = await getDashboard(db, u);
      expect(d.today).toHaveLength(1);
      expect(d.week).toHaveLength(0);
      expect(dueParts(d.today[0], u.timezone, fixed).day).toBe("Today");
    } finally {
      Settings.now = previous;
    }
  });
});

describe("calendar export", () => {
  it("exports an exam with a date but no time as an all-day event on its own day", async () => {
    const { buildCalendar } = await import("../../src/server/services/calendar-export");
    const u = await createUser(db);
    const inTenDays = new Date(Date.now() + 10 * DAY);
    const day = new Date(Date.UTC(inTenDays.getUTCFullYear(), inTenDays.getUTCMonth(), inTenDays.getUTCDate(), 8)); // 00:00 or 01:00 in Los Angeles
    await db.insert(s.tasks).values({ userId: u.id, title: "Midterm", normalizedTitle: "midterm", type: "exam", dueAt: day, allDay: true, timezone: "America/Los_Angeles", dateStatus: "time_assumed" });
    const ics = await buildCalendar(db, u.id);
    const ymd = day.toISOString().slice(0, 10).replace(/-/g, "");
    expect(ics).toContain(`DTSTART;VALUE=DATE:${ymd}`);
  });
});
