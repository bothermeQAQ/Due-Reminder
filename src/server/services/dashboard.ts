import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, importBatches, taskChanges, tasks, type User } from "../db/schema";
import { weekOfDate } from "../core/terms";
import { userContext } from "./context";
import { getCatalog } from "./catalog";
import { pendingReviewCount } from "./imports";
import { courseRef, isOverdue, listPendingConflicts, loadTaskDTOs } from "./tasks";
import type { DashboardDTO, TaskDTO } from "@/lib/types";

const DONE = (t: TaskDTO) => t.status === "done" || ["submitted", "graded", "excused"].includes(t.submissionStatus);
const EXAM = (t: TaskDTO) => ["exam", "midterm", "final"].includes(t.type) || (t.type === "quiz" && !!t.startAt);
const at = (t: TaskDTO) => t.dueAt ?? t.startAt;

export async function getDashboard(db: DB, user: User): Promise<DashboardDTO> {
  const now = DateTime.now().setZone(user.timezone);
  const all = await loadTaskDTOs(db, user.id);
  const active = all.filter((t) => t.lifecycle === "active");
  const open = active.filter((t) => !DONE(t));
  const sod = now.startOf("day").toISO()!;
  const eod = now.endOf("day").toISO()!;
  const in14 = now.plus({ days: 14 }).toISO()!;
  const byDate = (a: TaskDTO, b: TaskDTO) => (at(a) ?? "").localeCompare(at(b) ?? "");
  const iso = (s: string | null) => (s ? DateTime.fromISO(s).toISO()! : "");
  const today = open.filter((t) => at(t) && iso(at(t)) >= sod && iso(at(t)) <= eod).sort(byDate);
  const upcoming = open.filter((t) => !EXAM(t) && at(t) && iso(at(t)) > eod && iso(at(t)) <= in14).sort(byDate);
  const exams = active.filter((t) => EXAM(t) && ((at(t) && iso(at(t)) >= sod) || (!at(t) && (t.startAt || t.dateText)))).sort(byDate).slice(0, 10);
  const overdue = open.filter((t) => isOverdue(t)).sort(byDate);
  const completed = active.filter(DONE).sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt)).slice(0, 8);
  const needsDate = open.filter((t) => !t.dueAt && !EXAM(t)).slice(0, 10);

  const since = new Date(Date.now() - 14 * 86400000);
  const changes = await db
    .select({ c: taskChanges, title: tasks.title, course: courses })
    .from(taskChanges)
    .innerJoin(tasks, eq(tasks.id, taskChanges.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(eq(taskChanges.userId, user.id), gt(taskChanges.changedAt, since), isNull(tasks.deletedAt)))
    .orderBy(desc(taskChanges.changedAt))
    .limit(30);
  const recentChanges = changes
    .filter((r) => ["due_at", "late_due_at", "lifecycle"].includes(r.c.field))
    .slice(0, 10)
    .map((r) => ({
      id: r.c.id,
      field: r.c.field,
      oldValue: r.c.oldValue,
      newValue: r.c.newValue,
      kind: r.c.kind,
      sourceType: r.c.sourceType,
      evidence: r.c.evidence,
      changedAt: r.c.changedAt.toISOString(),
      taskId: r.c.taskId,
      taskTitle: r.title,
      course: courseRef(r.course),
    }));
  const catalog = await getCatalog(db, user);
  const ctx = await userContext(db, user);
  let term: DashboardDTO["term"] = null;
  if (ctx.term) {
    const inFinals = !!(ctx.term.finalsStart && ctx.term.finalsEnd && now.toISODate()! >= ctx.term.finalsStart && now.toISODate()! <= ctx.term.finalsEnd);
    const wk = weekOfDate(now, ctx.term);
    term = { name: ctx.term.name, week: wk !== null && wk >= 0 && wk <= 11 ? wk : null, inFinals };
  }
  const conflicts = await listPendingConflicts(db, user.id);
  const toReview = await pendingReviewCount(db, user.id);
  const endOfWeek = now.plus({ days: 7 }).toISO()!;
  const nowIso = now.toISO()!;
  const futureOpen = open.filter((t) => at(t) && iso(at(t)) >= nowIso).sort(byDate);
  const [{ n: committed }] = await db.select({ n: sql<number>`count(*)::int` }).from(importBatches).where(and(eq(importBatches.userId, user.id), eq(importBatches.status, "committed")));
  const canvas = catalog.find((c) => c.kind === "canvas");
  const gmail = catalog.find((c) => c.kind === "gmail");
  const setup: DashboardDTO["setup"] = [
    { id: "term", label: "Pick your academic term", description: "So “Week 5” and “finals week” resolve to real dates.", done: !!ctx.term, href: "/settings#term" },
    { id: "canvas", label: "Connect Canvas", description: "Paste your Calendar Feed link — assignments sync automatically.", done: !!canvas?.connections.some((c) => c.status === "connected"), href: "/integrations#canvas" },
    { id: "import", label: "Import a syllabus or course site", description: "PDFs, pasted text, course websites and GitHub repos.", done: Number(committed) > 0 || all.some((t) => t.sourceTypes.some((s) => ["syllabus_pdf", "syllabus_text", "web", "github"].includes(s))), href: "/review" },
    { id: "gmail", label: "Connect Gmail or import an email", description: "Catch extensions and cancellations announced by email.", done: !!gmail?.connections.length || all.some((t) => t.sourceTypes.some((s) => ["gmail", "email_file", "email_text"].includes(s))), href: "/integrations#gmail" },
    { id: "notify", label: "Turn on email or push reminders", description: "Get reminded even when Due Reminder isn't open.", done: ctx.settings.channels.email || ctx.settings.channels.push, href: "/settings#channels" },
  ];
  return {
    user: { name: user.name, isDemo: user.isDemo },
    term,
    stats: {
      dueToday: today.length,
      dueThisWeek: open.filter((t) => !EXAM(t) && at(t) && iso(at(t)) >= sod && iso(at(t)) <= endOfWeek).length,
      overdue: overdue.length,
      examsSoon: exams.filter((t) => at(t) && iso(at(t)) <= in14).length,
      toReview,
      conflicts: conflicts.length,
    },
    nextUp: futureOpen[0] ?? null,
    setup,
    now: now.toISO()!,
    timezone: user.timezone,
    today,
    upcoming,
    exams,
    overdue,
    completed,
    needsDate,
    recentChanges,
    conflicts,
    pendingReviewItems: toReview,
    sources: catalog.map((c) => ({ kind: c.kind, name: c.name, status: c.status, lastSyncedAt: c.connections.map((x) => x.lastSyncedAt).filter(Boolean).sort().pop() ?? null, detail: c.statusDetail })),
  };
}
