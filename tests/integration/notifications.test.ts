import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { SMTPServer } from "smtp-server";
import type { AddressInfo } from "node:net";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { activeOffset, deliverPending, generateDigests, generateReminders } from "../../src/server/notifications/scheduler";
import { resetEmailTransport } from "../../src/server/notifications/channels";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { tick } from "../../src/server/jobs/tick";
import { updateTask } from "../../src/server/services/tasks";

let db: DB;
let close: () => Promise<void>;
let smtp: SMTPServer;
const mails: Array<{ to: string; data: string }> = [];

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, session, cb) {
      let data = "";
      stream.on("data", (c) => (data += c));
      stream.on("end", () => {
        mails.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), data });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  const port = (smtp.server.address() as AddressInfo).port;
  process.env.SMTP_HOST = "127.0.0.1";
  process.env.SMTP_PORT = String(port);
  process.env.SMTP_FROM = "Due Reminder <noreply@localhost>";
  process.env.SMTP_IGNORE_TLS = "true";
  resetEmailTransport();
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(() => r()));
  await close();
});

const H = 3600_000;

async function seedTask(userId: string, dueAt: Date, title = "Homework 5", extra: Record<string, unknown> = {}) {
  const r = await ingestCandidates(db, userId, [{ sourceType: "canvas_ics", externalId: `ev-${title}-${Math.random()}`, title, type: "homework", course: { code: "DSC 190" }, dueAt: dueAt.toISOString(), dateStatus: "confirmed", evidence: "x", confidence: 0.97, ...extra } as never]);
  return r.results[0].taskId!;
}

describe("reminder windows", () => {
  it("picks only the current window (no stale 7-day reminder after downtime)", () => {
    const due = new Date("2026-12-10T08:00:00Z");
    const offsets = [10080, 4320, 1440, 720, 60];
    expect(activeOffset(due, new Date(due.getTime() - 8 * 24 * H), offsets)).toBeNull();
    expect(activeOffset(due, new Date(due.getTime() - 6 * 24 * H), offsets)).toBe(10080);
    expect(activeOffset(due, new Date(due.getTime() - 2 * 24 * H), offsets)).toBe(4320);
    expect(activeOffset(due, new Date(due.getTime() - 30 * 60000), offsets)).toBe(60);
    expect(activeOffset(due, new Date(due.getTime() + 1000), offsets)).toBeNull();
  });
});

describe("reminder generation & delivery", () => {
  let userId: string;
  beforeEach(async () => {
    userId = (await createUser(db, `n${Math.random().toString(36).slice(2, 7)}@example.edu`, { verified: true })).id;
    mails.length = 0;
  });

  it("creates each reminder exactly once even if the job runs repeatedly", async () => {
    const now = new Date();
    const taskId = await seedTask(userId, new Date(now.getTime() + 20 * H));
    const a = await generateReminders(db, now);
    const b = await generateReminders(db, now);
    const c = await generateReminders(db, new Date(now.getTime() + 60000));
    expect(a.reminders).toBeGreaterThanOrEqual(1);
    expect(b.reminders + c.reminders).toBe(0);
    const notes = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.taskId, taskId)));
    expect(notes.filter((n) => n.kind === "reminder")).toHaveLength(1);
    expect(notes[0].title).toMatch(/Due in 20 hours: Homework 5 \(DSC 190\)/);
  });

  it("doesn't remind about a week given instead of a day as if it started at midnight", async () => {
    const now = new Date();
    const start = new Date(now.getTime() + 5 * H);
    const r = await ingestCandidates(db, userId, [{ sourceType: "syllabus_pdf", externalId: `final-${Math.random()}`, title: "Final Exam", type: "final", course: { code: "DSC 190" }, startAt: start.toISOString(), endAt: new Date(start.getTime() + 6 * 24 * H).toISOString(), allDay: true, dateStatus: "week_only", dateText: "Finals week", evidence: "Final exam during finals week.", confidence: 0.9 } as never]);
    await generateReminders(db, now);
    const notes = await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, r.results[0].taskId!), eq(s.notifications.kind, "reminder")));
    expect(notes).toHaveLength(0);
  });

  it("stops reminding when the task is done or submitted", async () => {
    const now = new Date();
    const t1 = await seedTask(userId, new Date(now.getTime() + 5 * H), "Lab 3");
    await updateTask(db, userId, t1, { status: "done" });
    await seedTask(userId, new Date(now.getTime() + 5 * H), "Lab 4", { submissionStatus: "submitted" });
    await generateReminders(db, now);
    const notes = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.kind, "reminder")));
    expect(notes).toHaveLength(0);
  });

  it("re-arms reminders after a deadline change", async () => {
    const now = new Date();
    const taskId = await seedTask(userId, new Date(now.getTime() + 10 * H), "Project 1");
    await generateReminders(db, now);
    await updateTask(db, userId, taskId, { dueAt: new Date(now.getTime() + 40 * 60000).toISOString() });
    await generateReminders(db, now);
    const rem = await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, taskId), eq(s.notifications.kind, "reminder")));
    expect(rem).toHaveLength(2);
  });

  it("sends one overdue alert and mentions an open late window", async () => {
    const now = new Date();
    const taskId = await seedTask(userId, new Date(now.getTime() - 2 * H), "Homework 6", { lateDueAt: new Date(now.getTime() + 22 * H).toISOString() });
    await generateReminders(db, now);
    await generateReminders(db, now);
    const od = await db.select().from(s.notifications).where(and(eq(s.notifications.taskId, taskId), eq(s.notifications.kind, "overdue")));
    expect(od).toHaveLength(1);
    expect(od[0].body).toMatch(/Late submissions accepted until/);
  });

  it("alerts when a known deadline passes, not for work first added after its deadline", async () => {
    const now = new Date();
    const imported = await seedTask(userId, new Date(now.getTime() - 30 * H), "Homework 3");
    const known = await seedTask(userId, new Date(now.getTime() + H), "Homework 4");
    await generateReminders(db, new Date(now.getTime() + 2 * H));
    const od = await db.select().from(s.notifications).where(eq(s.notifications.kind, "overdue"));
    expect(od.some((n) => n.taskId === imported)).toBe(false);
    expect(od.some((n) => n.taskId === known)).toBe(true);
  });

  it("delivers email reminders over real SMTP and never twice", async () => {
    await db.update(s.userSettings).set({ channels: { inApp: true, email: true, push: false } }).where(eq(s.userSettings.userId, userId));
    const now = new Date();
    await seedTask(userId, new Date(now.getTime() + 3 * H), "Quiz 2");
    await generateReminders(db, now);
    const d1 = await deliverPending(db, now);
    const d2 = await deliverPending(db, now);
    expect(d1.sent).toBeGreaterThanOrEqual(1);
    expect(d2.sent).toBe(0);
    const mine = mails.filter((m) => m.data.includes("Quiz 2"));
    expect(mine).toHaveLength(1);
    expect(mine[0].data).toMatch(/Subject: Due in 3 hours: Quiz 2/);
  });

  it("builds a daily digest once per local day", async () => {
    const now = new Date();
    await seedTask(userId, new Date(now.getTime() + 30 * H), "Paper 2");
    await db.update(s.userSettings).set({ digestHour: 0 }).where(eq(s.userSettings.userId, userId));
    const a = await generateDigests(db, now);
    const b = await generateDigests(db, now);
    expect(a).toBeGreaterThanOrEqual(1);
    expect(b).toBe(0);
  });

  it("tick is safe to run concurrently (lease) and idempotent", async () => {
    const now = new Date();
    await seedTask(userId, new Date(now.getTime() + 2 * H), "Homework 9");
    const [r1, r2] = await Promise.all([tick(db, now, { skipSyncs: true }), tick(db, now, { skipSyncs: true })]);
    expect([r1.ran, r2.ran].filter(Boolean).length).toBeGreaterThanOrEqual(1);
    await tick(db, now, { skipSyncs: true });
    const rem = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.kind, "reminder")));
    expect(rem).toHaveLength(1);
  });
});
