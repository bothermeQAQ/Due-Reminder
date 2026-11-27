import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { courses, taskChanges, tasks, type User } from "../db/schema";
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
  return {
    now: now.toISO()!,
    timezone: user.timezone,
    today,
    upcoming,
    exams,
    overdue,
    completed,
    needsDate,
    recentChanges,
    conflicts: await listPendingConflicts(db, user.id),
    pendingReviewItems: await pendingReviewCount(db, user.id),
    sources: catalog.map((c) => ({ kind: c.kind, name: c.name, status: c.status, lastSyncedAt: c.connections.map((x) => x.lastSyncedAt).filter(Boolean).sort().pop() ?? null, detail: c.statusDetail })),
  };
}
