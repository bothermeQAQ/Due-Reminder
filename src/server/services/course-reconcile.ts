/**
 * Repairs duplicate courses created before course identity was fixed: imports of a course without a
 * standard code ("DSC CAPSTONE") made a new course for every item, and again on later syncs.
 *
 * Courses are duplicates only when they are the same course by the rules in engine/courses.ts: the
 * same student, the same term, the same course code, and no conflicting Canvas or Gradescope ids. A
 * group the student set up differently (name, muted, archived, reminders) is left alone and
 * reported. Each merge runs in one transaction: it records the rows as they were in course_merges,
 * moves the tasks to the surviving course, and only then removes the duplicates.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { courseMerges, courses, tasks, type Course } from "../db/schema";
import { courseKey, lockCourseIdentity } from "../engine/courses";

export interface ReconcileReport {
  /** Groups of duplicate courses found. */
  groups: number;
  /** Duplicate courses merged away (would be, in a dry run). */
  merged: number;
  /** Tasks moved to a surviving course (would be, in a dry run). */
  movedTasks: number;
  skipped: Array<{ userId: string; code: string; courses: number; reason: string }>;
}

const REASON = "duplicate course from import";

/** Why a group can't be merged automatically, or null when it can. */
function differs(group: Course[]): string | null {
  const distinct = (f: (c: Course) => unknown) => new Set(group.map(f).filter((v) => v !== null && v !== undefined).map((v) => JSON.stringify(v))).size;
  if (distinct((c) => c.canvasCourseId) > 1) return "different Canvas courses";
  if (distinct((c) => c.gradescopeCourseId) > 1) return "different Gradescope courses";
  if (distinct((c) => c.name) > 1) return "different names";
  if (new Set(group.map((c) => c.muted)).size > 1) return "muted differently";
  if (new Set(group.map((c) => c.hidden)).size > 1) return "archived differently";
  if (new Set(group.map((c) => JSON.stringify(c.reminderOffsets ?? null))).size > 1) return "different reminders";
  return null;
}

function groupDuplicates(rows: Course[]): Course[][] {
  const groups = new Map<string, Course[]>();
  for (const c of rows) {
    const k = JSON.stringify([c.userId, c.termId, c.isDemo, courseKey(c.code)]);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

async function taskCounts(db: DB, ids: string[]): Promise<Map<string, number>> {
  const rows = await db.select({ courseId: tasks.courseId, n: sql<number>`count(*)::int` }).from(tasks).where(inArray(tasks.courseId, ids)).groupBy(tasks.courseId);
  return new Map(rows.map((r) => [r.courseId!, Number(r.n)]));
}

/** The course that stays: one with a platform id, then the one with the most tasks, then the oldest. */
function survivorOf(group: Course[], counts: Map<string, number>): Course {
  return group.slice().sort((a, b) =>
    Number(!(b.canvasCourseId || b.gradescopeCourseId)) - Number(!(a.canvasCourseId || a.gradescopeCourseId)) ||
    (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) ||
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0];
}

/** Merges one group in a transaction; re-reads and re-checks it under the course lock first. */
async function mergeGroup(db: DB, userId: string, ids: string[]): Promise<{ merged: number; movedTasks: number; skipped?: string }> {
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    await lockCourseIdentity(tx, userId);
    const group = await tx.select().from(courses).where(and(eq(courses.userId, userId), inArray(courses.id, ids))).for("update");
    const still = groupDuplicates(group)[0];
    if (!still || still.length < 2) return { merged: 0, movedTasks: 0 };
    const why = differs(still);
    if (why) return { merged: 0, movedTasks: 0, skipped: why };
    const survivor = survivorOf(still, await taskCounts(tx, still.map((c) => c.id)));
    const dups = still.filter((c) => c.id !== survivor.id);
    const dupIds = dups.map((c) => c.id);
    const moved = await tx.select({ taskId: tasks.id, fromCourseId: tasks.courseId }).from(tasks).where(and(eq(tasks.userId, userId), inArray(tasks.courseId, dupIds)));
    await tx.insert(courseMerges).values({
      userId,
      survivorId: survivor.id,
      survivorBefore: JSON.parse(JSON.stringify(survivor)),
      merged: JSON.parse(JSON.stringify(dups)),
      movedTasks: moved.map((m) => ({ taskId: m.taskId, fromCourseId: m.fromCourseId! })),
      reason: REASON,
    });
    if (moved.length) await tx.update(tasks).set({ courseId: survivor.id }).where(and(eq(tasks.userId, userId), inArray(tasks.courseId, dupIds)));
    const learned = dups.flatMap((c) => [c.code, c.name, ...c.aliases]).filter((a): a is string => !!a && a !== survivor.code && a !== survivor.name);
    await tx.update(courses).set({
      aliases: [...new Set([...survivor.aliases, ...learned])].slice(0, 30),
      name: survivor.name ?? dups.find((c) => c.name)?.name ?? null,
      canvasCourseId: survivor.canvasCourseId ?? dups.find((c) => c.canvasCourseId)?.canvasCourseId ?? null,
      gradescopeCourseId: survivor.gradescopeCourseId ?? dups.find((c) => c.gradescopeCourseId)?.gradescopeCourseId ?? null,
      updatedAt: new Date(),
    }).where(eq(courses.id, survivor.id));
    await tx.delete(courses).where(and(eq(courses.userId, userId), inArray(courses.id, dupIds)));
    return { merged: dups.length, movedTasks: moved.length };
  });
}

/** Finds and merges duplicate courses, for one student or everyone. `dryRun` only reports. */
export async function reconcileDuplicateCourses(db: DB, opts: { userId?: string; dryRun?: boolean } = {}): Promise<ReconcileReport> {
  const rows = await db.select().from(courses).where(opts.userId ? eq(courses.userId, opts.userId) : undefined);
  const report: ReconcileReport = { groups: 0, merged: 0, movedTasks: 0, skipped: [] };
  for (const group of groupDuplicates(rows)) {
    report.groups++;
    const skip = (reason: string) => report.skipped.push({ userId: group[0].userId, code: group[0].code, courses: group.length, reason });
    const why = differs(group);
    if (why) {
      skip(why);
      continue;
    }
    if (opts.dryRun) {
      const counts = await taskCounts(db, group.map((c) => c.id));
      const survivor = survivorOf(group, counts);
      report.merged += group.length - 1;
      report.movedTasks += group.filter((c) => c.id !== survivor.id).reduce((n, c) => n + (counts.get(c.id) ?? 0), 0);
      continue;
    }
    const r = await mergeGroup(db, group[0].userId, group.map((c) => c.id));
    if (r.skipped) skip(r.skipped);
    report.merged += r.merged;
    report.movedTasks += r.movedTasks;
  }
  return report;
}
