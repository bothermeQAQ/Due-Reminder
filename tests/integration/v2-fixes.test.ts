/**
 * Regression tests for the V2 audit findings (docs/V2_AUDIT.md). Each test names the finding it covers.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { SMTPServer } from "smtp-server";
import type { AddressInfo } from "node:net";
import ICAL from "ical.js";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { deliverPending, generateReminders } from "../../src/server/notifications/scheduler";
import { resetEmailTransport } from "../../src/server/notifications/channels";
import { bulkUpdate, createManualTask, listTasks, updateTask } from "../../src/server/services/tasks";
import { routeCandidates, discardBatch, getBatch, updateItem, commitBatch } from "../../src/server/services/imports";
import { getDashboard } from "../../src/server/services/dashboard";
import { getSettings, rotateCalendarToken, updateCourse, updateSettings } from "../../src/server/services/settings";
import { requestPasswordReset, resetPassword } from "../../src/server/services/password-reset";
import { buildCalendar, userIdForCalendarToken } from "../../src/server/services/calendar-export";
import { createSession, userFromToken } from "../../src/server/auth/session";
import { login } from "../../src/server/services/accounts";
import { hashPassword } from "../../src/server/auth/password";
import type { Candidate } from "../../src/server/core/types";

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
  process.env.SMTP_HOST = "127.0.0.1";
  process.env.SMTP_PORT = String((smtp.server.address() as AddressInfo).port);
  process.env.SMTP_FROM = "Due Reminder <noreply@localhost>";
  process.env.SMTP_IGNORE_TLS = "true";
  resetEmailTransport();
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(() => r()));
  await close();
});

const H = 3600_000;
const D = 24 * H;
let n = 0;
const cand = (title: string, due: Date, extra: Partial<Candidate> = {}): Candidate =>
  ({ sourceType: "canvas_ics", externalId: `ev-${title}-${++n}`, title, type: "homework", course: { code: "DSC 190" }, dueAt: due.toISOString(), dateStatus: "confirmed", evidence: "x", confidence: 0.97, extractor: "structured", ...extra }) as Candidate;

async function notificationsFor(userId: string, kind: string) {
  return db.select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.kind, kind)));
}

describe("B1/B4 — alert switches and course mute are honoured", () => {
  it("no new-task or change alerts when those switches are off", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { newTaskAlerts: false, changeAlerts: false });
    const now = Date.now();
    const c = cand("Homework 1", new Date(now + 5 * D));
    await ingestCandidates(db, u.id, [c], { notify: true });
    await ingestCandidates(db, u.id, [{ ...c, dueAt: new Date(now + 6 * D).toISOString() }], { notify: true });
    expect(await notificationsFor(u.id, "new_task")).toHaveLength(0);
    expect(await notificationsFor(u.id, "change")).toHaveLength(0);
    // The change itself is still recorded in the task history.
    const [t] = await listTasks(db, u.id, {});
    expect(t.recentChange?.field).toBe("due_at");
  });

  it("sends them when on (control)", async () => {
    const u = await createUser(db);
    const now = Date.now();
    const c = cand("Homework 2", new Date(now + 5 * D));
    await ingestCandidates(db, u.id, [c], { notify: true });
    await ingestCandidates(db, u.id, [{ ...c, dueAt: new Date(now + 6 * D).toISOString() }], { notify: true });
    expect(await notificationsFor(u.id, "new_task")).toHaveLength(1);
    expect(await notificationsFor(u.id, "change")).toHaveLength(1);
  });

  it("a muted course gets no change alerts and no reminders", async () => {
    const u = await createUser(db);
    const now = Date.now();
    const c = cand("Homework 3", new Date(now + 2 * H));
    const r = await ingestCandidates(db, u.id, [c], { notify: true });
    const [task] = await db.select().from(s.tasks).where(eq(s.tasks.id, r.results[0].taskId!));
    await updateCourse(db, u.id, task.courseId!, { muted: true });
    await ingestCandidates(db, u.id, [{ ...c, dueAt: new Date(now + 3 * H).toISOString() }], { notify: true });
    await generateReminders(db, new Date());
    expect(await notificationsFor(u.id, "change")).toHaveLength(0);
    expect(await notificationsFor(u.id, "reminder")).toHaveLength(0);
  });
});

describe("B2 — archived courses leave the daily views and stop reminding", () => {
  it("archive hides from Today and reminders; tasks remain listed under the course", async () => {
    const u = await createUser(db);
    const now = Date.now();
    const r = await ingestCandidates(db, u.id, [cand("Homework 4", new Date(now + 3 * H))]);
    const [task] = await db.select().from(s.tasks).where(eq(s.tasks.id, r.results[0].taskId!));
    expect((await getDashboard(db, u)).today.length + (await getDashboard(db, u)).week.length).toBe(1);
    await updateCourse(db, u.id, task.courseId!, { hidden: true });
    const d = await getDashboard(db, u);
    expect(d.today).toHaveLength(0);
    expect(d.week).toHaveLength(0);
    await generateReminders(db, new Date());
    expect(await notificationsFor(u.id, "reminder")).toHaveLength(0);
    const all = await listTasks(db, u.id, { course: task.courseId!, status: "all" });
    expect(all).toHaveLength(1);
    expect(all[0].course?.archived).toBe(true);
  });
});

describe("A3 — overdue means actionable", () => {
  it("items past due > 14 days with unknown status are 'past', not overdue; a late window keeps them overdue", async () => {
    const u = await createUser(db);
    const now = Date.now();
    await ingestCandidates(db, u.id, [
      cand("Homework old", new Date(now - 40 * D)),
      cand("Homework recent", new Date(now - 3 * D)),
      cand("Homework late window", new Date(now - 20 * D), { lateDueAt: new Date(now + 1 * D).toISOString() }),
    ]);
    const d = await getDashboard(db, u);
    expect(d.overdue.map((t) => t.title).sort()).toEqual(["Homework late window", "Homework recent"]);
    expect(d.past.map((t) => t.title)).toEqual(["Homework old"]);
    expect((await listTasks(db, u.id, { status: "overdue" })).map((t) => t.title).sort()).toEqual(["Homework late window", "Homework recent"]);
    await generateReminders(db, new Date());
    const od = await notificationsFor(u.id, "overdue");
    expect(od.map((x) => x.title).join()).not.toMatch(/Homework old/);
  });
});

describe("C3/C4 — review items aren't re-queued after the user decided", () => {
  const webItem = (title: string, due: Date): Candidate =>
    ({ sourceType: "web", externalId: `web:${title}`, title, type: "homework", course: { code: "DSC 190" }, dueAt: due.toISOString(), dateStatus: "confirmed", evidence: title, confidence: 0.6, extractor: "rules" }) as Candidate;

  it("rejected items and discarded reviews stay gone on the next sync; changed content comes back", async () => {
    const u = await createUser(db);
    const [integ] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "course site", status: "connected", config: { url: "https://example.edu/", reviewed: false } }).returning();
    const due = new Date(Date.now() + 10 * D);
    const items = [webItem("Homework A", due), webItem("Homework B", due)];
    const first = await routeCandidates(db, u.id, items, { integrationId: integ.id, sourceType: "web", label: "site", forceReview: true });
    expect(first.batchId).toBeTruthy();
    // User rejects B and accepts A.
    const batch = await getBatch(db, u.id, first.batchId!);
    const b = batch.items!.find((i) => i.candidate.title === "Homework B")!;
    await updateItem(db, u.id, first.batchId!, b.id, { decision: "rejected" });
    await commitBatch(db, u.id, first.batchId!);
    // Next sync: same content → nothing new to review.
    const second = await routeCandidates(db, u.id, items, { integrationId: integ.id, sourceType: "web", label: "site" });
    expect(second.batchId).toBeNull();
    // B's date changed at the source → it is new information and is queued again.
    const third = await routeCandidates(db, u.id, [webItem("Homework B", new Date(due.getTime() + 2 * D))], { integrationId: integ.id, sourceType: "web", label: "site" });
    expect(third.batchId).toBeTruthy();
    await discardBatch(db, u.id, third.batchId!);
    const fourth = await routeCandidates(db, u.id, [webItem("Homework B", new Date(due.getTime() + 2 * D))], { integrationId: integ.id, sourceType: "web", label: "site" });
    expect(fourth.batchId).toBeNull();
  });

  it("discarding the first review of a web source marks it reviewed", async () => {
    const u = await createUser(db);
    const [integ] = await db.insert(s.integrations).values({ userId: u.id, kind: "web", label: "site", status: "connected", config: { url: "https://example.edu/x", reviewed: false } }).returning();
    const r = await routeCandidates(db, u.id, [webItem("Project 1", new Date(Date.now() + 9 * D))], { integrationId: integ.id, sourceType: "web", label: "site", forceReview: true });
    await discardBatch(db, u.id, r.batchId!);
    const [after] = await db.select().from(s.integrations).where(eq(s.integrations.id, integ.id));
    expect(after.config.reviewed).toBe(true);
  });
});

describe("C2 — bulk actions and undo", () => {
  it("bulk complete, delete and restore (undo) only touch the user's own tasks", async () => {
    const u = await createUser(db);
    const other = await createUser(db);
    const now = Date.now();
    const r = await ingestCandidates(db, u.id, [cand("Lab 1", new Date(now + 2 * D)), cand("Lab 2", new Date(now + 3 * D))]);
    const ro = await ingestCandidates(db, other.id, [cand("Lab 9", new Date(now + 2 * D))]);
    const ids = r.results.map((x) => x.taskId!);
    await bulkUpdate(db, u.id, { ids, action: "done" });
    expect((await listTasks(db, u.id, { status: "done" })).length).toBe(2);
    const del = await bulkUpdate(db, u.id, { ids: [...ids, ro.results[0].taskId!], action: "delete" });
    expect(del.ids.sort()).toEqual([...ids].sort()); // the other user's id is ignored
    expect(await listTasks(db, u.id, { status: "all" })).toHaveLength(0);
    await bulkUpdate(db, u.id, { ids, action: "restore" });
    expect(await listTasks(db, u.id, { status: "all" })).toHaveLength(2);
    const [otherTask] = await db.select().from(s.tasks).where(eq(s.tasks.id, ro.results[0].taskId!));
    expect(otherTask.deletedAt).toBeNull();
    // Status history records the bulk completion.
    const hist = await db.select().from(s.taskChanges).where(and(eq(s.taskChanges.taskId, ids[0]), eq(s.taskChanges.field, "status")));
    expect(hist.map((h) => h.newValue)).toContain("done");
  });
});

describe("Per-course and per-task reminder overrides", () => {
  it("task override › course override › user default; [] turns reminders off", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { reminderOffsets: [60] });
    const now = new Date();
    const r = await ingestCandidates(db, u.id, [cand("Quiz A", new Date(now.getTime() + 5 * H)), cand("Quiz B", new Date(now.getTime() + 5 * H), { course: { code: "CSE 100" } })]);
    const [a, b] = r.results.map((x) => x.taskId!);
    const [ta] = await db.select().from(s.tasks).where(eq(s.tasks.id, a));
    // Course of A: remind 6h before (now inside the window). B uses the default (1h → not yet).
    await updateCourse(db, u.id, ta.courseId!, { reminderOffsets: [360] });
    await generateReminders(db, now);
    let rem = await notificationsFor(u.id, "reminder");
    expect(rem.map((x) => x.taskId)).toEqual([a]);
    // Task override on B: 8h → fires now.
    await updateTask(db, u.id, b, { reminderOffsets: [480] });
    await generateReminders(db, now);
    rem = await notificationsFor(u.id, "reminder");
    expect(rem.map((x) => x.taskId).sort()).toEqual([a, b].sort());
    // A third task with reminders explicitly off.
    const c = (await ingestCandidates(db, u.id, [cand("Quiz C", new Date(now.getTime() + 30 * 60_000))])).results[0].taskId!;
    await updateTask(db, u.id, c, { reminderOffsets: [] });
    await generateReminders(db, now);
    expect((await notificationsFor(u.id, "reminder")).some((x) => x.taskId === c)).toBe(false);
  });
});

describe("D3 — delivery retries and completion", () => {
  it("does not deliver a pending reminder after the task was completed", async () => {
    const u = await createUser(db, undefined, { verified: true });
    await updateSettings(db, u, { channels: { inApp: true, email: true, push: false } });
    const now = new Date();
    const id = (await ingestCandidates(db, u.id, [cand("Reading 7", new Date(now.getTime() + 2 * H))])).results[0].taskId!;
    await generateReminders(db, now);
    await updateTask(db, u.id, id, { status: "done" });
    const before = mails.length;
    await deliverPending(db, now);
    expect(mails.slice(before).some((m) => m.data.includes("Reading 7"))).toBe(false);
    const [d] = await db
      .select({ status: s.notificationDeliveries.status })
      .from(s.notificationDeliveries)
      .innerJoin(s.notifications, eq(s.notifications.id, s.notificationDeliveries.notificationId))
      .where(and(eq(s.notifications.taskId, id), eq(s.notificationDeliveries.channel, "email")));
    expect(d.status).toBe("skipped");
  });
});

describe("E2 — password reset", () => {
  it("emails a one-hour single-use link, changes the password and signs out every session", async () => {
    const u = await createUser(db, "reset-me@example.edu");
    await db.update(s.users).set({ passwordHash: await hashPassword("old-password-123") }).where(eq(s.users.id, u.id));
    const sess = await createSession(db, u.id);
    const before = mails.length;
    const { token } = await requestPasswordReset(db, "Reset-Me@example.edu");
    expect(token).toBeTruthy();
    const mail = mails.slice(before).find((m) => m.to === "reset-me@example.edu")!;
    const body = mail.data.replace(/=\r?\n/g, "").replace(/=3D/g, "="); // undo quoted-printable
    expect(body).toContain(`/reset?token=${token}`);
    // Unknown emails get the same (silent) answer and no mail.
    const n2 = mails.length;
    await requestPasswordReset(db, "nobody@example.edu");
    expect(mails.length).toBe(n2);
    await expect(resetPassword(db, token!, "short")).rejects.toThrow(/at least 10/);
    await resetPassword(db, token!, "brand-new-password-456");
    await expect(resetPassword(db, token!, "another-password-789")).rejects.toThrow(/invalid|expired|used/i);
    expect(await userFromToken(db, sess.token)).toBeNull();
    expect((await login(db, "reset-me@example.edu", "brand-new-password-456")).id).toBe(u.id);
  });

  it("expired links are rejected", async () => {
    const u = await createUser(db, "reset-late@example.edu");
    const { token } = await requestPasswordReset(db, u.email, new Date(Date.now() - 2 * H));
    await expect(resetPassword(db, token!, "brand-new-password-456")).rejects.toThrow(/expired/);
  });
});

describe("F8 — calendar export", () => {
  it("exports a valid ICS with deadlines, exam ranges and all-day items; the token can be revoked", async () => {
    const u = await createUser(db);
    const now = Date.now();
    await ingestCandidates(db, u.id, [
      cand("Homework 9", new Date(now + 2 * D)),
      cand("Midterm", new Date(now + 4 * D), { type: "midterm", startAt: new Date(now + 4 * D).toISOString(), endAt: new Date(now + 4 * D + 80 * 60_000).toISOString() }),
    ]);
    await createManualTask(db, u.id, { title: "Read chapter 4", type: "reading", dueAt: new Date(now + 3 * D).toISOString(), allDay: true }, u.timezone, false);
    const ics = await buildCalendar(db, u.id);
    const cal = new ICAL.Component(ICAL.parse(ics));
    const evs = cal.getAllSubcomponents("vevent").map((v) => new ICAL.Event(v));
    expect(evs).toHaveLength(3);
    const mt = evs.find((e) => e.summary.includes("Midterm"))!;
    expect(mt.endDate.toJSDate().getTime() - mt.startDate.toJSDate().getTime()).toBe(80 * 60_000);
    expect(evs.find((e) => e.summary.includes("Read chapter 4"))!.startDate.isDate).toBe(true);
    expect(evs.find((e) => e.summary.includes("Homework 9"))!.summary).toBe("DSC 190: Homework 9");

    const token = (await rotateCalendarToken(db, u.id, true))!;
    expect(await userIdForCalendarToken(db, token)).toBe(u.id);
    expect((await getSettings(db, u.id)).calendarFeedPath).toBe(`/api/calendar/${token}`);
    const rotated = (await rotateCalendarToken(db, u.id, true))!;
    expect(await userIdForCalendarToken(db, token)).toBeNull();
    expect(await userIdForCalendarToken(db, rotated)).toBe(u.id);
    await rotateCalendarToken(db, u.id, false);
    expect(await userIdForCalendarToken(db, rotated)).toBeNull();
  });
});

describe("D4 — sync interval changes apply to scheduled syncs", () => {
  it("pulls a far-away next sync closer and turns background sync off with 0", async () => {
    const u = await createUser(db);
    const last = new Date(Date.now() - 10 * 60_000);
    const [i] = await db
      .insert(s.integrations)
      .values({ userId: u.id, kind: "canvas_ics", label: "Canvas", status: "connected", lastSyncedAt: last, nextSyncAt: new Date(Date.now() + 6 * H) })
      .returning();
    await updateSettings(db, u, { syncIntervalMinutes: 30 });
    let [after] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect(Math.abs(after.nextSyncAt!.getTime() - (last.getTime() + 30 * 60_000))).toBeLessThan(5_000);
    await updateSettings(db, u, { syncIntervalMinutes: 0 });
    [after] = await db.select().from(s.integrations).where(eq(s.integrations.id, i.id));
    expect(after.nextSyncAt).toBeNull();
  });
});

describe("Quick add creates a missing course", () => {
  it("newCourseCode finds or creates the course", async () => {
    const u = await createUser(db);
    const id1 = await createManualTask(db, u.id, { title: "PA 1", type: "assignment", newCourseCode: "cse100" }, u.timezone, false);
    const id2 = await createManualTask(db, u.id, { title: "PA 2", type: "assignment", newCourseCode: "CSE 100" }, u.timezone, false);
    const ts = await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id));
    expect(ts.find((t) => t.id === id1)!.courseId).toBe(ts.find((t) => t.id === id2)!.courseId);
    const cs = await db.select().from(s.courses).where(eq(s.courses.userId, u.id));
    expect(cs.map((c) => c.code)).toEqual(["CSE 100"]);
  });
});
