import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, importBatches, taskChanges, tasks, type User } from "../db/schema";
import { weekOfDate } from "../core/terms";
import { userContext } from "./context";
import { getCatalog } from "./catalog";
import { pendingReviewCount } from "./imports";
import { changeDTO, courseRef, listPendingConflicts, loadTaskDTOs } from "./tasks";
import { eventTime, isComplete, isExamLike, isOpen, isOverdue, isStalePast, windowEnd } from "@/lib/task-rules";
import { eventDateTime, eventIso } from "@/lib/tasks";
import type { DashboardDTO, TaskDTO } from "@/lib/types";

export async function getDashboard(db: DB, user: User, separateWindows = true): Promise<DashboardDTO> {
  const now = DateTime.now().setZone(user.timezone);
  const nowMs = now.toMillis();
  // Lists go by the day a task is shown on, the same day its label says ("Today", "Friday"). A
  // date-only deadline keeps its own calendar day in any time zone (see eventDateTime).
  const at = (t: TaskDTO) => {
    const iso = eventIso(t);
    return iso ? eventDateTime(t, iso, user.timezone).toMillis() : null;
  };
  // Archived courses are out of every daily view.
  const all = (await loadTaskDTOs(db, user.id)).filter((t) => !t.course?.archived);
  const active = all.filter((t) => t.lifecycle === "active");
  const open = active.filter((t) => isOpen(t));
  const sod = now.startOf("day").toMillis();
  const eod = now.endOf("day").toMillis();
  const in7 = now.plus({ days: 7 }).endOf("day").toMillis();
  const in30 = now.plus({ days: 30 }).endOf("day").toMillis();
  const byDate = (a: TaskDTO, b: TaskDTO) => (at(a) ?? 0) - (at(b) ?? 0);
  const within = (t: TaskDTO, from: number, to: number) => {
    const x = at(t);
    return x !== null && x >= from && x <= to;
  };
  // Also today: a date-only deadline whose day is already over here but not yet where it was set.
  const stillDue = (t: TaskDTO) => (at(t) ?? Infinity) < sod && (eventTime(t) ?? -Infinity) >= nowMs;
  const today = open.filter((t) => within(t, sod, eod) || stillDue(t)).sort(byDate);
  const week = open.filter((t) => within(t, eod + 1, in7)).sort(byDate);
  const exams = open.filter((t) => isExamLike(t) && within(t, sod, in30)).sort(byDate);
  const overdue = open.filter((t) => isOverdue(t, nowMs) && (at(t) ?? 0) < sod).sort(byDate);
  const past = open.filter((t) => windowEnd(t) !== null ? eventDateTime(t, t.endAt!, user.timezone).toMillis() < sod : isStalePast(t, nowMs)).sort((a, b) => byDate(b, a));
  const completed = active
    .filter((t) => isComplete(t) && Date.parse(t.completedAt ?? t.updatedAt) > nowMs - 3 * 86_400_000)
    .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))
    .slice(0, 10);
  // A week that has ended is in the past, not waiting for a date.
  const needsDate = open.filter((t) => at(t) === null && (separateWindows ? windowEnd(t) === null : !isStalePast(t, nowMs))).slice(0, 20);
  const windows = open.filter((t) => {
    if (windowEnd(t) === null) return false;
    return eventDateTime(t, t.startAt!, user.timezone).toMillis() <= in7
      && eventDateTime(t, t.endAt!, user.timezone).toMillis() >= sod;
  });

  const since = new Date(Date.now() - 14 * 86400000);
  const latest = db
    .selectDistinctOn([taskChanges.taskId, taskChanges.field], { id: taskChanges.id })
    .from(taskChanges)
    .innerJoin(tasks, eq(tasks.id, taskChanges.taskId))
    .where(and(eq(taskChanges.userId, user.id), inArray(taskChanges.field, ["due_at", "late_due_at", "lifecycle"]), gt(taskChanges.changedAt, since), isNull(tasks.deletedAt)))
    .orderBy(taskChanges.taskId, taskChanges.field, desc(taskChanges.changedAt), desc(taskChanges.id))
    .as("latest_changes");
  const changes = await db
    .select({ c: taskChanges, title: tasks.title, timezone: tasks.timezone, course: courses })
    .from(latest)
    .innerJoin(taskChanges, eq(taskChanges.id, latest.id))
    .innerJoin(tasks, eq(tasks.id, taskChanges.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .orderBy(desc(taskChanges.changedAt))
    .limit(10);
  const recentChanges = changes.map((r) => ({
    ...changeDTO(r.c),
    taskId: r.c.taskId,
    taskTitle: r.title,
    timezone: r.timezone,
    course: courseRef(r.course),
  }));
  const catalog = await getCatalog(db, user);
  const ctx = await userContext(db, user);
  let term: DashboardDTO["term"] = null;
  if (ctx.term) {
    const inFinals = !!(ctx.term.finalsStart && ctx.term.finalsEnd && now.toISODate()! >= ctx.term.finalsStart && now.toISODate()! <= ctx.term.finalsEnd);
    const wk = weekOfDate(now, ctx.term);
    term = { name: ctx.term.name, week: wk !== null && wk >= 0 && wk <= 10 ? wk : null, inFinals, endDate: ctx.term.endDate };
  }
  const conflicts = await listPendingConflicts(db, user.id);
  const toReview = await pendingReviewCount(db, user.id);
  const [{ n: committed }] = await db.select({ n: sql<number>`count(*)::int` }).from(importBatches).where(and(eq(importBatches.userId, user.id), eq(importBatches.status, "committed")));
  const canvas = catalog.find((c) => c.kind === "canvas");
  const gmail = catalog.find((c) => c.kind === "gmail");
  const setup: DashboardDTO["setup"] = [
    { id: "term", label: "Pick your academic term", description: "So “Week 5” and “finals week” resolve to real dates.", done: !!ctx.term, href: "/settings#term" },
    { id: "canvas", label: "Connect Canvas", description: "Paste your Calendar Feed link — assignments sync automatically.", done: !!canvas?.connections.some((c) => c.status === "connected"), href: "/sources#canvas" },
    { id: "import", label: "Import a syllabus or course site", description: "PDFs, pasted text, course websites and GitHub repos.", done: Number(committed) > 0 || all.some((t) => t.sourceTypes.some((s) => ["syllabus_pdf", "syllabus_text", "web", "github"].includes(s))), href: "/review" },
    { id: "gmail", label: "Connect Gmail or import an email", description: "Catch extensions and cancellations announced by email.", done: !!gmail?.connections.length || all.some((t) => t.sourceTypes.some((s) => ["gmail", "email_file", "email_text"].includes(s))), href: "/sources#gmail" },
    { id: "notify", label: "Turn on email or push reminders", description: "Get reminded even when Due Reminder isn't open.", done: ctx.settings.channels.email || ctx.settings.channels.push, href: "/settings#notifications" },
  ];
  return {
    now: now.toISO()!,
    timezone: user.timezone,
    user: { name: user.name, isDemo: user.isDemo },
    term,
    onboarded: !!ctx.settings.onboardedAt,
    counts: { overdue: overdue.length, today: today.length, week: week.length, exams: exams.length, review: toReview, conflicts: conflicts.length, past: past.length },
    overdue,
    today,
    week,
    exams,
    completed,
    needsDate,
    windows,
    past: past.slice(0, 30),
    recentChanges,
    conflicts,
    pendingReviewItems: toReview,
    sources: catalog.map((c) => ({ kind: c.kind, name: c.name, status: c.status, lastSyncedAt: c.connections.map((x) => x.lastSyncedAt).filter(Boolean).sort().pop() ?? null, detail: c.statusDetail })),
    setup,
  };
}
