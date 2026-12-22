/** Task queries and user actions. Every query is scoped by userId (data isolation boundary). */
import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { courses, taskChanges, taskConflicts, taskSources, tasks, type Course, type Task } from "../db/schema";
import { ApiError } from "../errors";
import { extractNumber, normalizeCourseCode, normalizeTitle } from "../core/normalize";
import { linkedExamTimes, retainedExamEnd } from "../core/exam-times";
import { resolveCourse, lockCourseIdentity } from "../engine/courses";
import { DATE_STATUSES, SUBMISSION_STATUSES, TASK_TYPES } from "../core/types";
import type { ChangeDTO, ConflictDTO, CourseRef, SourceDTO, TaskDTO, TaskDetailDTO } from "@/lib/types";
import { eventTime, windowEnd, isExamLike, isComplete, isOpen, isScheduled, isOverdue as overdueRule } from "@/lib/task-rules";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function courseRef(c: Course | null | undefined): CourseRef | null {
  return c ? { id: c.id, code: c.code, name: c.name, color: c.color, archived: c.hidden } : null;
}

export function toTaskDTO(t: Task, course: Course | null | undefined, extra: { sourceTypes?: string[]; pendingConflicts?: number; recentChange?: TaskDTO["recentChange"] } = {}): TaskDTO {
  return {
    id: t.id,
    title: t.title,
    type: t.type as TaskDTO["type"],
    requirement: t.requirement as TaskDTO["requirement"],
    course: courseRef(course),
    description: t.description,
    releaseAt: iso(t.releaseAt),
    startAt: iso(t.startAt),
    dueAt: iso(t.dueAt),
    endAt: iso(t.endAt),
    lateDueAt: iso(t.lateDueAt),
    lateAllDay: t.lateAllDay,
    allDay: t.allDay,
    timezone: t.timezone,
    dateStatus: t.dateStatus as TaskDTO["dateStatus"],
    dateText: t.dateText,
    status: t.status as TaskDTO["status"],
    completedAt: iso(t.completedAt),
    submissionStatus: t.submissionStatus as TaskDTO["submissionStatus"],
    lifecycle: t.lifecycle as TaskDTO["lifecycle"],
    url: t.url,
    confidence: t.confidence,
    needsReview: t.needsReview,
    sourceTypes: extra.sourceTypes ?? [],
    pendingConflicts: extra.pendingConflicts ?? 0,
    reminderOffsets: t.reminderOffsets ?? null,
    recentChange: extra.recentChange ?? null,
    lastSyncedAt: iso(t.lastSyncedAt),
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    isDemo: t.isDemo,
  };
}

export async function loadTaskDTOs(db: DB, userId: string, where?: ReturnType<typeof and>): Promise<TaskDTO[]> {
  const rows = await db
    .select({ task: tasks, course: courses })
    .from(tasks)
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt), where));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.task.id);
  const srcs = await db
    .select({ taskId: taskSources.taskId, sourceType: taskSources.sourceType })
    .from(taskSources)
    .where(and(eq(taskSources.userId, userId), inArray(taskSources.taskId, ids), isNull(taskSources.removedAt)));
  const conf = await db
    .select({ taskId: taskConflicts.taskId, n: sql<number>`count(*)::int` })
    .from(taskConflicts)
    .where(and(eq(taskConflicts.userId, userId), eq(taskConflicts.status, "pending"), inArray(taskConflicts.taskId, ids)))
    .groupBy(taskConflicts.taskId);
  const recent = await db
    .select()
    .from(taskChanges)
    .where(and(eq(taskChanges.userId, userId), inArray(taskChanges.taskId, ids), inArray(taskChanges.field, ["due_at", "lifecycle"]), ne(taskChanges.kind, "reread"), gt(taskChanges.changedAt, new Date(Date.now() - 7 * 86_400_000))))
    .orderBy(desc(taskChanges.changedAt));
  const st = new Map<string, Set<string>>();
  for (const s of srcs) st.set(s.taskId, (st.get(s.taskId) ?? new Set()).add(s.sourceType));
  const cf = new Map(conf.map((c) => [c.taskId, Number(c.n)]));
  const rc = new Map<string, TaskDTO["recentChange"]>();
  for (const c of recent) {
    // Only changes that moved an existing date (not the first time a date was set).
    if (rc.has(c.taskId) || (c.field === "due_at" && !c.oldValue)) continue;
    rc.set(c.taskId, { field: c.field, from: c.oldValue, to: c.newValue, fromAllDay: c.oldAllDay === true, toAllDay: c.newAllDay === true, at: c.changedAt.toISOString(), sourceType: c.sourceType, kind: c.kind });
  }
  return rows.map((r) => toTaskDTO(r.task, r.course, { sourceTypes: [...(st.get(r.task.id) ?? [])], pendingConflicts: cf.get(r.task.id) ?? 0, recentChange: rc.get(r.task.id) ?? null }));
}

export const taskFilterSchema = z.object({
  q: z.string().max(200).optional(),
  course: z.string().uuid().optional(),
  type: z.enum(TASK_TYPES).optional(),
  status: z.enum(["open", "done", "all", "overdue", "needs_date", "cancelled"]).optional(),
  sort: z.enum(["due_asc", "due_desc", "updated"]).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export async function listTasks(db: DB, userId: string, f: z.infer<typeof taskFilterSchema>): Promise<TaskDTO[]> {
  let list = await loadTaskDTOs(db, userId);
  const now = Date.now();
  if (f.q) {
    const q = f.q.toLowerCase();
    list = list.filter((t) => t.title.toLowerCase().includes(q) || t.course?.code.toLowerCase().includes(q) || t.course?.name?.toLowerCase().includes(q) || t.description?.toLowerCase().includes(q));
  }
  if (f.course) list = list.filter((t) => t.course?.id === f.course);
  if (f.type) list = list.filter((t) => t.type === f.type);
  const status = f.status ?? "open";
  if (status === "open") list = list.filter((t) => isOpen(t));
  else if (status === "done") list = list.filter((t) => isComplete(t));
  else if (status === "overdue") list = list.filter((t) => overdueRule(t, now));
  else if (status === "needs_date") list = list.filter((t) => isOpen(t) && eventTime(t) === null && windowEnd(t) === null);
  else if (status === "cancelled") list = list.filter((t) => t.lifecycle !== "active");
  if (f.from || f.to) {
    const from = f.from ? Date.parse(f.from) : -Infinity;
    const to = f.to ? Date.parse(f.to) : Infinity;
    list = list.filter((task) => {
      const time = eventTime(task);
      if (time !== null) return time >= from && time <= to;
      const end = windowEnd(task);
      return end !== null && end >= from && Date.parse(task.startAt!) <= to;
    });
  }
  const key = (t: TaskDTO) => t.dueAt ?? t.startAt ?? t.endAt ?? "9999";
  if (f.sort === "due_desc") list.sort((a, b) => key(b).localeCompare(key(a)));
  else if (f.sort === "updated") list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  else list.sort((a, b) => key(a).localeCompare(key(b)));
  return list;
}

export function isOverdue(t: TaskDTO, now = Date.now()): boolean {
  return overdueRule(t, now);
}

async function ownedTask(db: DB, userId: string, id: string): Promise<Task> {
  const [t] = await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)));
  if (!t) throw new ApiError(404, "Task not found.");
  return t;
}

/** A change; oldAllDay/newAllDay mark a deadline value that is a date with no time. */
export function changeDTO(c: typeof taskChanges.$inferSelect): ChangeDTO {
  return {
    id: c.id,
    field: c.field,
    oldValue: c.oldValue,
    newValue: c.newValue,
    oldAllDay: c.oldAllDay === true,
    newAllDay: c.newAllDay === true,
    kind: c.kind,
    sourceType: c.sourceType,
    evidence: c.evidence,
    changedAt: c.changedAt.toISOString(),
  };
}

function conflictDTO(c: typeof taskConflicts.$inferSelect, task?: { title: string; timezone: string }): ConflictDTO {
  return {
    id: c.id,
    taskId: c.taskId,
    taskTitle: task?.title,
    timezone: task?.timezone,
    field: c.field,
    currentValue: c.currentValue,
    proposedValue: c.proposedValue,
    currentAllDay: c.currentAllDay === true,
    proposedAllDay: c.proposedAllDay === true,
    sourceType: c.sourceType,
    evidence: c.evidence,
    reason: c.reason,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
  };
}

export async function getTaskDetail(db: DB, userId: string, id: string): Promise<TaskDetailDTO> {
  const t = await ownedTask(db, userId, id);
  const [course] = t.courseId ? await db.select().from(courses).where(eq(courses.id, t.courseId)) : [];
  const srcs = await db.select().from(taskSources).where(and(eq(taskSources.taskId, id), eq(taskSources.userId, userId))).orderBy(taskSources.firstSeenAt);
  const changes = await db.select().from(taskChanges).where(and(eq(taskChanges.taskId, id), eq(taskChanges.userId, userId))).orderBy(desc(taskChanges.changedAt));
  const conflicts = await db.select().from(taskConflicts).where(and(eq(taskConflicts.taskId, id), eq(taskConflicts.userId, userId))).orderBy(desc(taskConflicts.createdAt));
  const base = toTaskDTO(t, course, { sourceTypes: [...new Set(srcs.filter((s) => !s.removedAt).map((s) => s.sourceType))], pendingConflicts: conflicts.filter((c) => c.status === "pending").length });
  return {
    ...base,
    sources: srcs.map(
      (s): SourceDTO => ({
        id: s.id,
        sourceType: s.sourceType,
        sourceLabel: s.sourceLabel,
        sourceUrl: s.sourceUrl,
        evidence: s.evidence,
        evidenceLocation: s.evidenceLocation ?? null,
        evidenceAt: iso(s.evidenceAt),
        observedTitle: s.observedTitle,
        observedDueAt: iso(s.observedDueAt),
        // Older manual sources omitted precision. The owned deadline still has it.
        observedAllDay: s.observedAllDay ?? (s.sourceType === "manual" && s.id === t.dueSourceId && !!s.observedDueAt && s.observedDueAt.getTime() === t.dueAt?.getTime() && t.allDay),
        observedLateDueAt: iso(s.observedLateDueAt),
        observedLateAllDay: s.observedLateAllDay === true,
        confidence: s.confidence,
        firstSeenAt: s.firstSeenAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        removedAt: iso(s.removedAt),
        ownsDueDate: s.id === t.dueSourceId,
      }),
    ),
    changes: changes.map(changeDTO),
    conflicts: conflicts.map((c) => conflictDTO(c)),
  };
}

export async function listPendingConflicts(db: DB, userId: string): Promise<ConflictDTO[]> {
  const rows = await db
    .select({ c: taskConflicts, title: tasks.title, timezone: tasks.timezone })
    .from(taskConflicts)
    .innerJoin(tasks, eq(tasks.id, taskConflicts.taskId))
    .where(and(eq(taskConflicts.userId, userId), eq(taskConflicts.status, "pending"), isNull(tasks.deletedAt)))
    .orderBy(desc(taskConflicts.createdAt));
  return rows.map((r) => conflictDTO(r.c, r));
}

const isoOrNull = z.string().datetime({ offset: true }).nullable();

export const taskInputSchema = z.object({
  title: z.string().trim().min(1).max(300),
  type: z.enum(TASK_TYPES).default("assignment"),
  courseId: z.string().uuid().nullable().optional(),
  /** Quick add: a course code typed by the user that isn't a course yet ("CSE 100") — created on save. */
  newCourseCode: z.string().trim().min(2).max(40).optional(),
  description: z.string().max(5000).nullable().optional(),
  dueAt: isoOrNull.optional(),
  startAt: isoOrNull.optional(),
  endAt: isoOrNull.optional(),
  lateDueAt: isoOrNull.optional(),
  /** With lateDueAt: the late deadline is a date with no time (lateDueAt is the end of that day). */
  lateAllDay: z.boolean().optional(),
  releaseAt: isoOrNull.optional(),
  allDay: z.boolean().optional(),
  dateStatus: z.enum(DATE_STATUSES).optional(),
  dateText: z.string().max(200).nullable().optional(),
  url: z.string().url().max(2000).nullable().optional(),
  submissionStatus: z.enum(SUBMISSION_STATUSES).optional(),
  reminderOffsets: z.array(z.number().int().min(5).max(60 * 24 * 30)).max(12).nullable().optional(),
});

async function assertCourse(db: DB, userId: string, courseId: string | null | undefined) {
  if (!courseId) return;
  const [c] = await db.select({ id: courses.id }).from(courses).where(and(eq(courses.id, courseId), eq(courses.userId, userId)));
  if (!c) throw new ApiError(400, "Unknown course.");
}

function reminderOffsets(offsets?: number[] | null) {
  return offsets == null ? null : [...new Set(offsets)].sort((a, b) => b - a);
}

export async function createManualTask(db: DB, userId: string, input: z.infer<typeof taskInputSchema>, tz: string, isDemo: boolean) {
  await assertCourse(db, userId, input.courseId);
  const now = new Date();
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    if (!input.courseId && input.newCourseCode) {
      const list = await tx.select().from(courses).where(eq(courses.userId, userId));
      const course = await resolveCourse(tx, userId, list, { code: normalizeCourseCode(input.newCourseCode) ?? input.newCourseCode }, { create: true, isDemo });
      input = { ...input, courseId: course?.id ?? null };
    }
    const [t] = await tx
      .insert(tasks)
      .values({
        userId,
        courseId: input.courseId ?? null,
        title: input.title,
        normalizedTitle: normalizeTitle(input.title),
        taskNumber: extractNumber(input.title),
        type: input.type,
        description: input.description ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        startAt: input.startAt ? new Date(input.startAt) : null,
        endAt: input.endAt ? new Date(input.endAt) : null,
        lateDueAt: input.lateDueAt ? new Date(input.lateDueAt) : null,
        lateAllDay: !!input.lateDueAt && !!input.lateAllDay,
        releaseAt: input.releaseAt ? new Date(input.releaseAt) : null,
        allDay: input.allDay ?? false,
        timezone: tz,
        dateStatus: input.dueAt ? "confirmed" : input.dateStatus ?? (input.startAt && isExamLike({ type: input.type, startAt: input.startAt }) ? "confirmed" : "tbd"),
        dateText: input.dateText ?? null,
        url: input.url ?? null,
        confidence: 1,
        reminderOffsets: reminderOffsets(input.reminderOffsets),
        submissionStatus: input.submissionStatus,
        isDemo,
        dueLockedByUser: !!input.dueAt,
      })
      .returning();
    const [src] = await tx
      .insert(taskSources)
      .values({
        userId, taskId: t.id, sourceType: "manual", externalId: `manual:${t.id}`,
        sourceLabel: "Added manually", evidence: "Created by you", observedTitle: t.title,
        observedDueAt: t.dueAt, observedAllDay: t.dueAt ? t.allDay : null,
        observedLateDueAt: t.lateDueAt, observedLateAllDay: t.lateDueAt ? t.lateAllDay : null,
        confidence: 1, evidenceAt: now,
      })
      .returning();
    await tx.update(tasks).set({ dueSourceId: src.id }).where(eq(tasks.id, t.id));
    return t.id;
  });
}

export const taskPatchSchema = taskInputSchema.partial().extend({
  type: z.enum(TASK_TYPES).optional(), // The creation default must not turn edits into type changes.
  status: z.enum(["open", "done"]).optional(),
  lifecycle: z.enum(["active", "cancelled"]).optional(),
});

export async function updateTask(db: DB, userId: string, id: string, patch: z.infer<typeof taskPatchSchema>) {
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    await lockCourseIdentity(tx, userId);
    const t = await ownedTask(tx, userId, id);
    await assertCourse(tx, userId, patch.courseId);
    const now = new Date();
    const set: Partial<Task> = { updatedAt: now };
    const changes: Array<{ field: string; oldValue: string | null; newValue: string | null; oldAllDay?: boolean | null; newAllDay?: boolean | null }> = [];
    /** allDay: for a deadline, whether the old and new values are dates with no time. */
    const track = (field: string, oldV: unknown, newV: unknown, allDay?: { old: boolean; new: boolean }) => {
      const o = oldV instanceof Date ? oldV.toISOString() : oldV == null ? null : String(oldV);
      const n = newV instanceof Date ? newV.toISOString() : newV == null ? null : String(newV);
      if (o !== n || (o !== null && allDay && allDay.old !== allDay.new)) changes.push({ field, oldValue: o, newValue: n, ...(allDay && { oldAllDay: o === null ? null : allDay.old, newAllDay: n === null ? null : allDay.new }) });
    };
    if (patch.title !== undefined) {
      track("title", t.title, patch.title);
      set.title = patch.title;
      set.normalizedTitle = normalizeTitle(patch.title);
      set.taskNumber = extractNumber(patch.title);
    }
    if (patch.type !== undefined) set.type = patch.type;
    if (patch.reminderOffsets !== undefined) set.reminderOffsets = reminderOffsets(patch.reminderOffsets);
    if (patch.courseId !== undefined) set.courseId = patch.courseId;
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.url !== undefined) set.url = patch.url;
    const editsDue = patch.dueAt !== undefined || (patch.allDay !== undefined && t.dueAt !== null && t.allDay !== patch.allDay);
    if (editsDue) {
      const nd = patch.dueAt === undefined ? t.dueAt : patch.dueAt ? new Date(patch.dueAt) : null;
      track("due_at", t.dueAt, nd, { old: t.allDay, new: patch.allDay ?? t.allDay });
      Object.assign(set, linkedExamTimes(t, nd, patch.allDay ?? t.allDay));
      if (windowEnd(t) !== null) {
        // Once a day is chosen, the old range boundaries must never become exam times.
        set.startAt = null;
        set.endAt = null;
      }
      set.dueAt = nd;
      set.dueLockedByUser = true; // later automatic updates become conflicts instead of overwriting
      set.dateStatus = patch.dateStatus ?? (nd ? "confirmed" : "tbd");
      set.needsReview = false;
    }
    if (patch.dateStatus !== undefined && patch.dueAt === undefined) set.dateStatus = patch.dateStatus;
    if (patch.dateText !== undefined) set.dateText = patch.dateText;
    if (patch.allDay !== undefined) set.allDay = patch.allDay;
    for (const k of ["startAt", "endAt", "lateDueAt", "releaseAt"] as const) {
      if (patch[k] !== undefined) {
        const nd = patch[k] ? new Date(patch[k]!) : null;
        if (k === "lateDueAt") {
          set.lateAllDay = !!nd && !!patch.lateAllDay;
          track("late_due_at", t.lateDueAt, nd, { old: t.lateAllDay, new: set.lateAllDay });
        }
        set[k] = nd;
      }
    }
    if (patch.startAt !== undefined && patch.endAt === undefined && isScheduled(t)) {
      set.endAt = retainedExamEnd(t, set.startAt ?? null, set.allDay ?? t.allDay);
    }
    if (patch.submissionStatus !== undefined) {
      track("submission_status", t.submissionStatus, patch.submissionStatus);
      set.submissionStatus = patch.submissionStatus;
    }
    if (patch.status !== undefined) {
      track("status", t.status, patch.status);
      set.status = patch.status;
      set.completedAt = patch.status === "done" ? now : null;
    }
    if (patch.lifecycle !== undefined) {
      track("lifecycle", t.lifecycle, patch.lifecycle);
      set.lifecycle = patch.lifecycle;
    }
    await tx.update(tasks).set(set).where(and(eq(tasks.id, id), eq(tasks.userId, userId)));
    if (changes.length) {
      await tx.insert(taskChanges).values(changes.map((c) => ({ ...c, userId, taskId: id, kind: "user", sourceType: "manual", evidence: "Edited by you", changedAt: now })));
    }
    const editedFields = changes.map(c => c.field).filter(f => ["due_at", "late_due_at", "lifecycle"].includes(f));
    if (editedFields.length) {
      await tx.update(taskConflicts).set({ status: "rejected", resolvedAt: now }).where(and(
        eq(taskConflicts.taskId, id), eq(taskConflicts.status, "pending"), inArray(taskConflicts.field, editedFields),
      ));
    }
    if (editsDue || patch.lateDueAt !== undefined) {
      const observations = {
        ...(editsDue && { observedDueAt: set.dueAt, observedAllDay: set.dueAt ? (set.allDay ?? t.allDay) : null }),
        ...(patch.lateDueAt !== undefined && { observedLateDueAt: set.lateDueAt, observedLateAllDay: set.lateDueAt ? set.lateAllDay : null }),
        evidenceAt: now, lastSeenAt: now,
      };
      const [source] = await tx.insert(taskSources)
        .values({ userId, taskId: id, sourceType: "manual", externalId: `manual:${id}`, sourceLabel: "Edited by you", evidence: "Deadline set manually", confidence: 1, ...observations })
        .onConflictDoUpdate({ target: [taskSources.userId, taskSources.sourceType, taskSources.externalId], set: observations })
        .returning({ id: taskSources.id });
      if (editsDue) await tx.update(tasks).set({ dueSourceId: source.id }).where(eq(tasks.id, id));
    }
  });
}

/** Soft delete: keeps a tombstone so future syncs don't re-create it. */
export async function deleteTask(db: DB, userId: string, id: string) {
  await ownedTask(db, userId, id);
  await db.update(tasks).set({ deletedAt: new Date() }).where(and(eq(tasks.id, id), eq(tasks.userId, userId)));
}

export async function resolveConflict(db: DB, userId: string, conflictId: string, accept: boolean) {
  const stale = await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    await lockCourseIdentity(tx, userId);
    const [c] = await tx.select().from(taskConflicts).where(and(eq(taskConflicts.id, conflictId), eq(taskConflicts.userId, userId)));
    if (!c) throw new ApiError(404, "Conflict not found.");
    if (c.status !== "pending") throw new ApiError(409, "Already resolved.");
    const t = await ownedTask(tx, userId, c.taskId);
    const now = new Date();
    // Older pending records and updates from another source can predate the current task value.
    const due = c.field === "due_at";
    const dateField = due || c.field === "late_due_at";
    const value = dateField ? iso(due ? t.dueAt : t.lateDueAt) : t.lifecycle;
    const precisionChanged = dateField && value !== null && c.currentAllDay !== null && c.currentAllDay !== (due ? t.allDay : t.lateAllDay);
    if (value !== c.currentValue || precisionChanged) {
      await tx.update(taskConflicts).set({ status: "rejected", resolvedAt: now }).where(eq(taskConflicts.id, c.id));
      return true;
    }
    await tx.update(taskConflicts).set({ status: accept ? "accepted" : "rejected", resolvedAt: now }).where(eq(taskConflicts.id, c.id));
    if (!accept) return;
    if (c.field === "due_at") {
      const nd = c.proposedValue ? new Date(c.proposedValue) : null;
      // The source's date with its own precision: a date with no time stays one, a stated time stays stated.
      const allDay = !!nd && c.proposedAllDay === true;
      await tx.update(tasks).set({ ...(windowEnd(t) !== null ? { startAt: null, endAt: null } : linkedExamTimes(t, nd, allDay)), dueAt: nd, allDay, dueSourceId: c.sourceId, dateStatus: nd ? (allDay ? "time_assumed" : "confirmed") : "tbd", dueLockedByUser: false, updatedAt: now }).where(eq(tasks.id, t.id));
    } else if (c.field === "late_due_at") {
      await tx.update(tasks).set({
        lateDueAt: c.proposedValue ? new Date(c.proposedValue) : null,
        lateAllDay: !!c.proposedValue && c.proposedAllDay === true, updatedAt: now,
      }).where(eq(tasks.id, t.id));
    } else if (c.field === "lifecycle") {
      await tx.update(tasks).set({ lifecycle: c.proposedValue ?? "active", updatedAt: now }).where(eq(tasks.id, t.id));
    }
    await tx.insert(taskChanges).values({ userId, taskId: t.id, field: c.field, oldValue: c.currentValue, newValue: c.proposedValue, oldAllDay: c.currentAllDay, newAllDay: c.proposedAllDay, kind: "conflict_resolved", sourceType: c.sourceType, sourceId: c.sourceId, evidence: c.evidence, changedAt: now });
    // Other pending conflicts on the same field are now stale.
    await tx.update(taskConflicts).set({ status: "rejected", resolvedAt: now }).where(and(eq(taskConflicts.taskId, t.id), eq(taskConflicts.field, c.field), eq(taskConflicts.status, "pending")));
  });
  if (stale) throw new ApiError(409, "This task has changed. Check its current value.");
}

export const bulkSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  action: z.enum(["done", "open", "delete", "restore", "cancel", "activate", "set_course", "set_type"]),
  courseId: z.string().uuid().nullable().optional(),
  type: z.enum(TASK_TYPES).optional(),
});

/** Bulk actions. `restore` undoes a delete (the tombstone is cleared). Returns the affected ids for undo. */
export async function bulkUpdate(db: DB, userId: string, input: z.infer<typeof bulkSchema>): Promise<{ ids: string[] }> {
  const now = new Date();
  const owned = await db
    .select({ id: tasks.id, status: tasks.status, lifecycle: tasks.lifecycle, deletedAt: tasks.deletedAt })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), inArray(tasks.id, input.ids)));
  const ids = owned.map((o) => o.id);
  if (!ids.length) throw new ApiError(404, "No matching tasks.");
  const where = and(eq(tasks.userId, userId), inArray(tasks.id, ids));
  switch (input.action) {
    case "done":
    case "open": {
      await db.update(tasks).set({ status: input.action, completedAt: input.action === "done" ? now : null, updatedAt: now }).where(and(where, isNull(tasks.deletedAt)));
      const changed = owned.filter((o) => o.status !== input.action && !o.deletedAt);
      if (changed.length)
        await db.insert(taskChanges).values(changed.map((o) => ({ userId, taskId: o.id, field: "status", oldValue: o.status, newValue: input.action, kind: "user", sourceType: "manual", evidence: "Changed by you", changedAt: now })));
      break;
    }
    case "delete":
      await db.update(tasks).set({ deletedAt: now }).where(where);
      break;
    case "restore":
      await db.update(tasks).set({ deletedAt: null, updatedAt: now }).where(and(where, isNotNull(tasks.deletedAt)));
      break;
    case "cancel":
    case "activate": {
      const lifecycle = input.action === "cancel" ? "cancelled" : "active";
      await db.update(tasks).set({ lifecycle, updatedAt: now }).where(where);
      // Recorded like any other choice of the student's, so a later sync can tell it from the source's.
      const changed = owned.filter((o) => o.lifecycle !== lifecycle);
      if (changed.length)
        await db.insert(taskChanges).values(changed.map((o) => ({ userId, taskId: o.id, field: "lifecycle", oldValue: o.lifecycle, newValue: lifecycle, kind: "user", sourceType: "manual", evidence: "Changed by you", changedAt: now })));
      break;
    }
    case "set_course":
      await assertCourse(db, userId, input.courseId);
      await db.update(tasks).set({ courseId: input.courseId ?? null, updatedAt: now }).where(where);
      break;
    case "set_type":
      if (!input.type) throw new ApiError(400, "type is required.");
      await db.update(tasks).set({ type: input.type, updatedAt: now }).where(where);
      break;
  }
  return { ids };
}
