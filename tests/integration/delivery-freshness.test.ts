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
import { sendTestNotification } from "../../src/server/services/notifications";
import { reminderRecipients } from "../../src/server/notifications/recipients";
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
    const u = await createUser(db, undefined, { verified: true });
    await updateSettings(db, u, { channels: { inApp: true, email: true, push: false }, reminderOffsets: [60] });
    const now = new Date("2026-12-03T12:00:00Z");
    const dueAt = new Date(now.getTime() + 3_600_000);
    const [t] = await db.insert(s.tasks).values({ userId: u.id, title: "Test deadline", normalizedTitle: "test deadline", type: "homework", dueAt }).returning();
    expect((await generateReminders(db, now)).reminders).toBe(1);
    return { u, t, now, dueAt };
  };

  it("does not send even test messages to an unverified legacy account", async () => {
    const u = await createUser(db);
    await expect(updateSettings(db, u, { channels: { inApp: true, email: true, push: false } })).rejects.toThrow(/verified email/);
    expect(await sendTestNotification(db, u, "email")).toMatchObject({ status: "skipped" });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("rejects unrelated addresses and skips an unverified legacy preference without redirecting it", async () => {
    const { u, now } = await setup();
    const another = await createUser(db, "other@example.edu", { verified: true });
    await expect(updateSettings(db, u, { notificationEmail: another.email })).rejects.toThrow(/verified email/);
    await db.update(s.userSettings).set({ notificationEmail: another.email }).where(eq(s.userSettings.userId, u.id));
    expect(await deliverPending(db, now)).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmail).not.toHaveBeenCalled();
    await updateSettings(db, u, { notificationEmail: null });
    expect((await reminderRecipients(db, u.id)).recipient).toBe(u.email);
  });

  it("delivers to a verified linked address, then stops after unlinking", async () => {
    const { u, now } = await setup();
    const alternate = "linked@example.edu";
    await db.insert(s.userIdentities).values({ userId: u.id, provider: "google", subject: "alt-id", email: alternate, emailVerified: false });
    await expect(updateSettings(db, u, { notificationEmail: alternate })).rejects.toThrow(/verified email/);
    await db.update(s.userIdentities).set({ emailVerified: true }).where(eq(s.userIdentities.userId, u.id));
    await updateSettings(db, u, { notificationEmail: alternate });
    expect((await deliverPending(db, now)).sent).toBe(1);
    expect(vi.mocked(sendEmail).mock.calls[0][0]).toBe(alternate);
    await db.delete(s.userIdentities).where(eq(s.userIdentities.userId, u.id));
    // A paused email address must not block a change to another channel.
    await updateSettings(db, u, { channels: { inApp: true, email: true, push: true } });
    expect((await reminderRecipients(db, u.id)).recipient).toBeNull();
    await updateSettings(db, u, { channels: { inApp: true, email: false, push: true } });
    await expect(updateSettings(db, u, { channels: { inApp: true, email: true, push: true } }))
      .rejects.toMatchObject({ code: "unverified_recipient" });
    expect(await sendTestNotification(db, u, "email")).toMatchObject({ status: "skipped" });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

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

  it.each(["turn off email", "finish work"])("rechecks the next message when I %s during delivery", async (change) => {
    const { u, now, dueAt } = await setup();
    await db.insert(s.tasks).values({ userId: u.id, title: "Second task", normalizedTitle: "second task", type: "homework", dueAt });
    expect((await generateReminders(db, now)).reminders).toBe(1);
    vi.mocked(sendEmail).mockImplementationOnce(async () => {
      if (change === "turn off email") {
        await updateSettings(db, u, { channels: { inApp: true, email: false, push: false } });
      } else {
        await db.update(s.tasks).set({ status: "done" }).where(eq(s.tasks.userId, u.id));
      }
      return { messageId: "first" };
    });
    expect(await deliverPending(db, now)).toMatchObject({ sent: 1, skipped: 1 });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("is dropped when the deadline was extended before it went out", async () => {
    const { u, t, now, dueAt } = await setup();
    await updateTask(db, u.id, t.id, { dueAt: new Date(dueAt.getTime() + DAY * 2).toISOString() });
    const r = await deliverPending(db, new Date(now.getTime() + 60_000));
    expect(r).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("names a date-only deadline by the course day without counting down to an assumed time", async () => {
    const u = await createUser(db, undefined, { timezone: "Asia/Tokyo", verified: true });
    await updateSettings(db, u, { channels: { inApp: true, email: true, push: false }, reminderOffsets: [60] });
    const dueAt = new Date("2026-12-06T07:59:00Z"); // Dec 5 in Los Angeles, Dec 6 in Tokyo
    const now = new Date(dueAt.getTime() - 3_600_000);
    await db.insert(s.tasks).values({
      userId: u.id, title: "Essay", normalizedTitle: "essay", type: "homework",
      dueAt, allDay: true, dateStatus: "time_assumed", timezone: "America/Los_Angeles",
    });
    expect((await generateReminders(db, now)).reminders).toBe(1);
    const [note] = await db.select().from(s.notifications).where(eq(s.notifications.kind, "reminder"));
    expect(note.title).toBe("Due Sat Dec 5: Essay");
    expect(note.body).toBe("Due Sat Dec 5 (time not specified).");
    expect((await deliverPending(db, new Date(now.getTime() + 60_000))).sent).toBe(1);
    expect(vi.mocked(sendEmail).mock.calls[0].slice(1, 3)).toEqual([note.title, note.body]);
  });

  it("sends only the replacement when the deadline moves by less than a minute", async () => {
    const { t, now, dueAt } = await setup();
    await db.update(s.tasks).set({ dueAt: new Date(dueAt.getTime() - 30_000) }).where(eq(s.tasks.id, t.id));
    expect((await generateReminders(db, now)).reminders).toBe(1);
    expect(await deliverPending(db, now)).toMatchObject({ sent: 1, skipped: 1 });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("drops a late import's overdue alert when the late submission window closes", async () => {
    const u = await createUser(db, undefined, { verified: true });
    await updateSettings(db, u, { channels: { inApp: true, email: true, push: false }, overdueAlerts: true });
    const now = new Date("2026-12-03T12:00:00Z");
    const lateDueAt = new Date(now.getTime() + 60_000);
    await db.insert(s.tasks).values({
      userId: u.id, title: "Late import", normalizedTitle: "late import", type: "homework",
      dueAt: new Date(now.getTime() - DAY), createdAt: now, lateDueAt,
    });
    expect((await generateReminders(db, now)).overdue).toBe(1);
    expect(await deliverPending(db, lateDueAt)).toMatchObject({ sent: 0, skipped: 1 });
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
  const queuedDigest = async () => {
    const u = await createUser(db, undefined, { timezone: "America/Los_Angeles", verified: true });
    const now = new Date("2026-12-04T01:00:00Z"); // Dec 3, 5 PM in Los Angeles
    await updateSettings(db, u, { digestEnabled: true, digestHour: 8, channels: { inApp: true, email: true, push: false } });
    const dueAt = new Date(now.getTime() + 2 * DAY);
    const [t] = await db.insert(s.tasks).values({ userId: u.id, title: "Old task", normalizedTitle: "old task", dueAt }).returning();
    expect(await generateDigests(db, now)).toBe(1);
    return { u, now, t, dueAt };
  };

  it("refreshes the digest when tasks change between queuing and delivery", async () => {
    const { u, now, t, dueAt } = await queuedDigest();
    await db.update(s.tasks).set({ status: "done" }).where(eq(s.tasks.id, t.id));
    await db.insert(s.tasks).values({ userId: u.id, title: "New task", normalizedTitle: "new task", dueAt });
    expect((await deliverPending(db, new Date(now.getTime() + 60_000))).sent).toBe(1);
    const body = vi.mocked(sendEmail).mock.calls[0][2];
    expect(body).toContain("New task");
    expect(body).not.toContain("Old task");
  });

  it("skips a queued digest that no longer contains any tasks", async () => {
    const { now, t } = await queuedDigest();
    await db.update(s.tasks).set({ deletedAt: now }).where(eq(s.tasks.id, t.id));
    expect(await deliverPending(db, now)).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("sends only the new day's digest after a backlog crosses local midnight", async () => {
    const { now } = await queuedDigest();
    const nextMorning = new Date(now.getTime() + 15 * 3_600_000); // still Dec 4 UTC
    expect(await generateDigests(db, nextMorning)).toBe(1);
    expect(await deliverPending(db, nextMorning)).toMatchObject({ sent: 1, skipped: 1 });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("counts every upcoming task and uses the dashboard's overdue rules", async () => {
    const u = await createUser(db, undefined, { timezone: "UTC" });
    const now = new Date("2026-12-03T12:00:00Z");
    await updateSettings(db, u, { digestEnabled: true, digestHour: 8 });
    const dueAt = new Date(now.getTime() + DAY);
    const past = new Date(now.getTime() - DAY);
    await db.insert(s.tasks).values([
      ...Array.from({ length: 16 }, (_, i) => ({ userId: u.id, title: `Task ${i}`, normalizedTitle: `task ${i}`, dueAt })),
      { userId: u.id, title: "Quiz", normalizedTitle: "quiz", type: "quiz", startAt: past, dueAt: past },
    ]);
    expect(await generateDigests(db, now)).toBe(1);
    const [n] = await db.select().from(s.notifications).where(eq(s.notifications.kind, "digest"));
    expect(n.title).toContain("16 due");
    expect(n.title).not.toContain("overdue");
    expect(n.body.split("\n")).toHaveLength(15);
  });

  it("counts an older deadline that still accepts late submissions", async () => {
    const u = await createUser(db, undefined, { timezone: "UTC" });
    const now = new Date("2026-12-03T12:00:00Z");
    await updateSettings(db, u, { digestEnabled: true, digestHour: 8 });
    await db.insert(s.tasks).values({
      userId: u.id, title: "Late work", normalizedTitle: "late work",
      dueAt: new Date(now.getTime() - 15 * DAY), lateDueAt: new Date(now.getTime() + DAY),
    });
    expect(await generateDigests(db, now)).toBe(1);
    const [n] = await db.select().from(s.notifications).where(eq(s.notifications.kind, "digest"));
    expect(n.title).toContain("1 overdue");
  });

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
