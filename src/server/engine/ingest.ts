/**
 * The unified deadline engine. Every adapter's output flows through `ingestCandidates`:
 *
 *   candidate ─┬─ known (source, external id)? → update that task
 *              ├─ cross-key / course+title+number+date match? → link source to existing task
 *              └─ otherwise → create task
 *
 * Updates go through `decideDueChange` (apply / conflict / ignore) and every applied change is
 * recorded in task_changes with its evidence. All writes for one call happen in one transaction.
 */
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { DateTime } from "luxon";
import { isEvent, isScheduled } from "@/lib/task-rules";
import type { DB } from "../db/client";
import { courses, taskChanges, taskConflicts, taskSources, tasks, userSettings, users, type Course, type Task, type TaskSource } from "../db/schema";
import { linkedExamTimes, retainedExamEnd } from "../core/exam-times";
import { bestMatch, distinctCanvasAssignments, decideDueChange, MESSAGE_SOURCES, SOURCE_AUTHORITY, STRUCTURED_SOURCES, type MatchableTask } from "../core/matching";
import { extractNumber, normalizeTitle, stripCourseSuffix } from "../core/normalize";
import { candidateSchema, SOURCE_LABELS, type Candidate, type SourceType } from "../core/types";
import { queueNotification } from "../notifications/queue";
import { findCourse, hasCourseIdentity, lockCourseIdentity, resolveCourse } from "./courses";

export type IngestAction =
  | "created"
  | "updated"
  | "unchanged"
  | "linked"
  | "conflict"
  | "cancelled"
  | "skipped_deleted"
  | "skipped_no_match"
  | "invalid";

export interface IngestItemResult {
  action: IngestAction;
  taskId?: string;
  title: string;
  note?: string;
  changes?: string[];
  canSeparate?: boolean;
  matchedTitle?: string;
  possibleTaskId?: string;
  possibleTaskTitle?: string;
  matchReasons?: string[];
}

export interface IngestOptions {
  integrationId?: string | null;
  importBatchId?: string | null;
  now?: Date;
  /** Send new-task / change notifications (false for previews, true for syncs & commits). */
  notify?: boolean;
  /** First sync of a source: summarise instead of one "new task" notification per item. */
  bulk?: boolean;
  /** Original source titles for rows the student explicitly renamed in review. */
  originalTitles?: Record<number, string>;
  /** Import review: user chose to merge candidate i into this task. */
  forceTaskIds?: Record<number, string | "new">;
  /** Import review: the student corrected candidate i's dates; this is what the source itself said. */
  sourceDates?: Record<number, SourceDates>;
}

export interface SourceDates {
  dueAt: string | null;
  /** The due date had no time. */
  allDay?: boolean;
  startAt: string | null;
  lateDueAt: string | null;
  /** The late deadline had no time. */
  lateAllDay?: boolean;
  releaseAt: string | null;
  dateStatus: string;
}

export interface IngestStats {
  created: number;
  updated: number;
  unchanged: number;
  linked: number;
  conflicts: number;
  cancelled: number;
  skipped: number;
}

interface State {
  courses: Course[];
  /** The student's current term: new courses join it, and it is preferred among same-named ones. */
  termId: string | null;
  tasks: Task[];
  sourcesByTask: Map<string, TaskSource[]>;
  sourceByIdentity: Map<string, TaskSource>;
  isDemo: boolean;
  /** The student's own zone, for an item whose source gave none. */
  timezone: string;
  userNamedTasks: Set<string>;
}

const idKey = (t: string, e: string) => `${t}|${e}`;

async function loadState(db: DB, userId: string): Promise<State> {
  const [u] = await db.select({ isDemo: users.isDemo, timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const courseRows = await db.select().from(courses).where(eq(courses.userId, userId));
  const [settings] = await db.select({ termId: userSettings.currentTermId }).from(userSettings).where(eq(userSettings.userId, userId));
  const taskRows = await db.select().from(tasks).where(eq(tasks.userId, userId));
  const sourceRows = await db.select().from(taskSources).where(eq(taskSources.userId, userId));
  const sourcesByTask = new Map<string, TaskSource[]>();
  const sourceByIdentity = new Map<string, TaskSource>();
  for (const s of sourceRows) {
    if (!sourcesByTask.has(s.taskId)) sourcesByTask.set(s.taskId, []);
    sourcesByTask.get(s.taskId)!.push(s);
    sourceByIdentity.set(idKey(s.sourceType, s.externalId), s);
  }
  const editedTitles = await db.selectDistinct({ id: taskChanges.taskId }).from(taskChanges)
    .where(and(eq(taskChanges.userId, userId), eq(taskChanges.field, "title"), eq(taskChanges.kind, "user")));
  return { userNamedTasks: new Set(editedTitles.map(row => row.id)), courses: courseRows, termId: settings?.termId ?? null, tasks: taskRows, sourcesByTask, sourceByIdentity, isDemo: !!u?.isDemo, timezone: u?.timezone ?? "UTC" };
}

function toMatchable(t: Task, sources: TaskSource[]): MatchableTask {
  return {
    id: t.id,
    courseId: t.courseId,
    title: t.title,
    normalizedTitle: t.normalizedTitle,
    taskNumber: t.taskNumber,
    type: t.type as MatchableTask["type"],
    dueAt: t.dueAt,
    deletedAt: t.deletedAt,
    crossKeys: sources.flatMap((s) => s.crossKeys),
    seriesKey: t.seriesKey,
  };
}

const d = (s: string | null | undefined) => (s ? new Date(s) : null);
const sameInstant = (a: Date | null | undefined, b: Date | null | undefined) =>
  (!a && !b) || (!!a && !!b && Math.abs(a.getTime() - b.getTime()) < 60_000);
/** The same day and time on the clock, each read in its own zone. */
const sameWallTime = (a: Date, aZone: string, b: Date, bZone: string) =>
  DateTime.fromJSDate(a, { zone: aZone }).toFormat("yyyy-MM-dd HH:mm") === DateTime.fromJSDate(b, { zone: bZone }).toFormat("yyyy-MM-dd HH:mm");

export function fmtDue(dt: Date | null, tz: string, allDay = false): string {
  if (!dt) return "no date";
  const x = DateTime.fromJSDate(dt, { zone: tz });
  return allDay ? x.toFormat("ccc LLL d") : x.toFormat("ccc LLL d, h:mm a ZZZZ");
}

/** "extended to Sunday" (no time) → keep the task's existing time of day. */
function applyInheritedTime(newDue: Date, oldDue: Date | null, tz: string): Date {
  if (!oldDue) return newDue;
  const o = DateTime.fromJSDate(oldDue, { zone: tz });
  const n = DateTime.fromJSDate(newDue, { zone: tz });
  return n.set({ hour: o.hour, minute: o.minute, second: 0, millisecond: 0 }).toJSDate();
}

export async function ingestCandidates(db: DB, userId: string, input: Candidate[], opts: IngestOptions = {}): Promise<{ results: IngestItemResult[]; stats: IngestStats }> {
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    return ingestWithin(tx, userId, input, opts);
  });
}

class PreviewRollback extends Error {
  constructor(public payload: IngestItemResult[]) {
    super("preview-rollback");
  }
}

/** Dry run: executes the real engine inside a transaction and rolls it back. */
export async function previewCandidates(db: DB, userId: string, input: Candidate[], opts: Omit<IngestOptions, "notify"> = {}): Promise<IngestItemResult[]> {
  try {
    await db.transaction(async (txRaw) => {
      const { results } = await ingestWithin(txRaw as unknown as DB, userId, input, { ...opts, notify: false });
      throw new PreviewRollback(results);
    });
  } catch (e) {
    if (e instanceof PreviewRollback) return e.payload;
    throw e;
  }
  return [];
}

async function ingestWithin(tx: DB, userId: string, input: Candidate[], opts: IngestOptions) {
  const now = opts.now ?? new Date();
  const state = await loadState(tx, userId);
  const checked = input.map((c) => candidateSchema.safeParse(c));
  // A new course is needed: take the course lock before any write, so a concurrent import of the
  // same course waits here and then finds the course this one creates.
  if (checked.some((p) => p.success && hasCourseIdentity(p.data.course) && !findCourse(state.courses, p.data.course, state.termId))) {
    await lockCourseIdentity(tx, userId);
    state.courses = await tx.select().from(courses).where(eq(courses.userId, userId));
  }
  const results: IngestItemResult[] = [];
  const stats: IngestStats = { created: 0, updated: 0, unchanged: 0, linked: 0, conflicts: 0, cancelled: 0, skipped: 0 };
  const createdTitles: string[] = [];

  for (let i = 0; i < input.length; i++) {
    const parsed = checked[i];
    if (!parsed.success) {
      results.push({ action: "invalid", title: String((input[i] as Candidate)?.title ?? "?"), note: parsed.error.issues[0]?.message });
      stats.skipped++;
      continue;
    }
    const c = parsed.data;
    const res = await ingestOne(tx, userId, c, state, opts, now, opts.forceTaskIds?.[i]);
    const originalTitle = opts.originalTitles?.[i];
    if (originalTitle && res.taskId && res.title === stripCourseSuffix(c.title).title
      && ["created", "updated", "linked", "unchanged", "conflict"].includes(res.action)) {
      await tx.insert(taskChanges).values({
        userId, taskId: res.taskId, field: "title", kind: "user", sourceType: "manual",
        oldValue: res.matchedTitle ?? originalTitle, newValue: res.title, evidence: "Renamed in import review", changedAt: now,
      });
      state.userNamedTasks.add(res.taskId);
    }
    const said = opts.sourceDates?.[i];
    if (said && res.taskId) await keepReviewedDates(tx, c, said, res.taskId, state);
    results.push(res);
    switch (res.action) {
      case "created":
        stats.created++;
        createdTitles.push(res.title);
        break;
      case "updated":
        stats.updated++;
        break;
      case "unchanged":
        stats.unchanged++;
        break;
      case "linked":
        stats.linked++;
        break;
      case "conflict":
        stats.conflicts++;
        break;
      case "cancelled":
        stats.cancelled++;
        break;
      default:
        stats.skipped++;
    }
  }
  if (opts.notify && opts.bulk && createdTitles.length > 0) {
    const src = input[0] ? SOURCE_LABELS[input[0].sourceType] : "import";
    await queueNotification(tx, userId, {
      kind: "new_task",
      title: `${createdTitles.length} new task${createdTitles.length > 1 ? "s" : ""} from ${src}`,
      body: createdTitles.slice(0, 8).join(", ") + (createdTitles.length > 8 ? `, and ${createdTitles.length - 8} more` : ""),
      url: "/tasks",
      dedupeKey: `bulk:${opts.integrationId ?? opts.importBatchId ?? "x"}:${now.toISOString().slice(0, 16)}`,
    });
  }
  return { results, stats };
}

async function ingestOne(
  tx: DB,
  userId: string,
  c: Candidate,
  state: State,
  opts: IngestOptions,
  now: Date,
  forced: string | "new" | undefined,
): Promise<IngestItemResult> {
  const cleanTitle = stripCourseSuffix(c.title).title || c.title;
  // A calendar cancels an entry by its id. Another lecture or meeting of the same name isn't it.
  if (c.intent === "cancellation" && c.evidenceLocation?.uid) return cancelCalendarEntry(tx, userId, c, state, opts, now);
  const existingSource = state.sourceByIdentity.get(idKey(c.sourceType, c.externalId)) ?? (await adoptPreviousSource(tx, c, state, opts));
  let task: Task | undefined;
  let source: TaskSource | undefined = existingSource;
  let matchNote: string | undefined;
  let canSeparate = false;

  const course = await resolveCourse(tx, userId, state.courses, c.course, { create: true, isDemo: state.isDemo, termId: state.termId });
  const courseId = course?.id ?? null;

  if (existingSource) {
    task = state.tasks.find((t) => t.id === existingSource.taskId);
    // Older versions could attach several feed assignments to the same task by title/time.
    // Retain the original task and its edits. Rehome only a feed source with a conflicting Canvas ID.
    if (task && !task.deletedAt && existingSource.sourceType === "canvas_ics") {
      const siblings = state.sourcesByTask.get(task.id) ?? [];
      const owner = siblings.find(s => s.id === task!.dueSourceId);
      if (owner?.sourceType === "canvas_ics" && owner.integrationId === existingSource.integrationId &&
          distinctCanvasAssignments(existingSource.crossKeys, owner.crossKeys)) {
        return createTask(tx, userId, c, cleanTitle, courseId, state, opts, now, existingSource);
      }
    }
  } else if (forced && forced !== "new") {
    task = state.tasks.find((t) => t.id === forced);
    matchNote = "merged by you";
  } else {
    // Two lectures, meetings or exams of one calendar are two items, however alike their names and times
    // are. (A deadline can be listed twice, as the assignment and as a reminder of it.)
    const anotherEntry = (s: TaskSource) => s.sourceType === "canvas_ics" && !s.removedAt && (s.integrationId ?? null) === (opts.integrationId ?? null)
      && !!s.evidenceLocation?.uid && s.externalId !== c.externalId && !s.crossKeys.some((k) => c.crossKeys?.includes(k));
    const candidates = c.sourceType === "canvas_ics" && c.evidenceLocation?.uid && c.startAt ? state.tasks.filter((t) => !(state.sourcesByTask.get(t.id) ?? []).some(anotherEntry)) : state.tasks;
    const pool = candidates.map((t) => toMatchable(t, state.sourcesByTask.get(t.id) ?? []));
    const { match, possible, ambiguous } = bestMatch({ ...c, title: cleanTitle }, courseId, pool);
    // A split overrides a title/date suggestion. A shared platform ID still identifies one task.
    const changeOnly = c.intent === "cancellation" || c.intent === "submission";
    if (match && match.score < 1 && forced === "new" && !changeOnly) {
      const created = await createTask(tx, userId, c, cleanTitle, courseId, state, opts, now);
      return { ...created, possibleTaskId: match.task.id, possibleTaskTitle: match.task.title };
    }
    if (match) {
      canSeparate = match.score < 1 && !changeOnly;
      task = state.tasks.find((t) => t.id === match.task.id);
      matchNote = `matched existing task (${match.reasons.join(", ")})`;
    } else if (possible && (c.intent === "cancellation" || c.intent === "submission")) {
      return {
        action: "skipped_no_match",
        title: cleanTitle,
        note: ambiguous ? "ambiguous: several courses have a task with this name" : "no confident match",
        possibleTaskId: possible.task.id,
        possibleTaskTitle: possible.task.title,
        matchReasons: possible.reasons,
      };
    } else if (possible) {
      matchNote = undefined;
      // fall through to creation, but report the possible duplicate for review UIs
      const created = await createTask(tx, userId, c, cleanTitle, courseId, state, opts, now);
      return { ...created, possibleTaskId: possible.task.id, possibleTaskTitle: possible.task.title, matchReasons: possible.reasons, note: ambiguous ? "ambiguous course — created separately" : "possible duplicate — created separately" };
    }
  }

  if (!task) {
    if (c.intent === "cancellation" || c.intent === "submission") {
      return { action: "skipped_no_match", title: cleanTitle, note: "no existing task to update" };
    }
    return createTask(tx, userId, c, cleanTitle, courseId, state, opts, now);
  }

  // ── Existing task ──
  const matchedTitle = task.title;
  if (!source) source = await insertSource(tx, userId, task.id, c, opts, now, state);
  if (task.deletedAt) {
    await touchSource(tx, source, c, now);
    return { action: "skipped_deleted", taskId: task.id, title: task.title, note: "you deleted this task earlier" };
  }
  const changes = await updateTask(tx, userId, task, source, c, state, opts, now, !!existingSource);
  await touchSource(tx, source, c, now);
  if (changes.conflict) return { action: "conflict", canSeparate, matchedTitle, taskId: task.id, title: task.title, note: changes.conflict, changes: changes.applied };
  if (changes.cancelled) return { action: "cancelled", taskId: task.id, title: task.title, changes: changes.applied };
  if (changes.applied.length) return { action: "updated", canSeparate, matchedTitle, taskId: task.id, title: task.title, changes: changes.applied, note: matchNote };
  return { action: existingSource ? "unchanged" : "linked", canSeparate, matchedTitle, taskId: task.id, title: task.title, note: matchNote };
}

/** A source's calendar entry: the entry's own id, and which meeting of a series. */
function calendarEntry(s: Pick<TaskSource, "sourceType" | "externalId" | "evidenceLocation">): { uid: string; occurrence: string | null } | null {
  // The id holds both, also for rows stored before evidenceLocation did.
  const id = s.sourceType === "canvas_ics" ? s.externalId : s.externalId.match(/:ics:(.+)$/s)?.[1];
  if (!id) return null;
  const m = id.match(/^(.+)::(\d{4}-\d\d-\d\dT[\d:.]+Z)$/s);
  return m ? { uid: m[1], occurrence: m[2] } : { uid: id, occurrence: null };
}

/** Canvas numbers its entries per school, so the same id at another school is another entry. */
const isCanvasUid = (uid: string) => /^event-[a-z-]+-\d+$/.test(uid);
const canvasHosts = (keys: string[]) => keys.filter((k) => k.startsWith("canvas:")).map((k) => k.split(":assignment:")[0]);

/** The stored entries a cancellation names: one meeting, that one and all later ones, or everything with the id. */
function cancelledSources(c: Candidate, state: State, opts: IngestOptions): TaskSource[] {
  const { uid, occurrence, following } = c.evidenceLocation as { uid: string; occurrence?: string; following?: boolean };
  const matches = [...state.sourcesByTask.values()].flat().filter((s) => {
    const entry = calendarEntry(s);
    if (!entry || entry.uid !== uid) return false;
    return !occurrence || entry.occurrence === occurrence || (!!following && !!entry.occurrence && entry.occurrence > occurrence);
  });
  const integrationId = opts.integrationId ?? null;
  const own = matches.filter((s) => s.sourceType === c.sourceType && (s.integrationId ?? null) === integrationId);
  // A connected calendar speaks for its own entries first, and by a Canvas number only for those.
  if (c.sourceType === "canvas_ics" && integrationId && (own.length || isCanvasUid(uid))) return own;
  if (!isCanvasUid(uid)) return matches;
  const hosts = new Set(canvasHosts(c.crossKeys ?? []));
  const possible = hosts.size ? matches.filter((s) => { const at = canvasHosts(s.crossKeys); return !at.length || at.some((h) => hosts.has(h)); }) : matches;
  // Two connected calendars have an entry with this number and nothing says which is meant.
  return new Set(possible.map((s) => s.integrationId).filter(Boolean)).size > 1 ? [] : possible;
}

/**
 * Cancels what the student has of a calendar entry. The cancellation may give no title or time, and what
 * it gives isn't a new date: each source keeps what it last said, so an entry put back on is compared to that.
 */
async function cancelCalendarEntry(tx: DB, userId: string, c: Candidate, state: State, opts: IngestOptions, now: Date): Promise<IngestItemResult> {
  await adoptPreviousSource(tx, c, state, opts);
  const { occurrence } = c.evidenceLocation as { occurrence?: string };
  const base = occurrence && c.externalId.endsWith(`::${occurrence}`) ? c.externalId.slice(0, -occurrence.length - 2) : c.externalId;
  const results: IngestItemResult[] = [];
  const handled = new Set<string>();
  for (const match of cancelledSources(c, state, opts)) {
    const task = state.tasks.find((t) => t.id === match.taskId);
    if (!task || handled.has(task.id)) continue;
    // Older versions could attach another assignment to this task. That one being cancelled isn't this one.
    const owner = (state.sourcesByTask.get(task.id) ?? []).find((s) => s.id === task.dueSourceId);
    if (owner && distinctCanvasAssignments(match.crossKeys, owner.crossKeys)) continue;
    handled.add(task.id);
    const at = calendarEntry(match)!.occurrence;
    const said: Candidate = {
      ...c,
      externalId: at ? `${base}::${at}` : base,
      title: match.observedTitle ?? task.title,
      evidenceLocation: { ...c.evidenceLocation, occurrence: at ?? undefined, following: undefined },
    };
    const known = state.sourceByIdentity.get(idKey(c.sourceType, said.externalId));
    if (known && known.taskId !== task.id) continue;
    const source = known ?? (await insertSource(tx, userId, task.id, said, opts, now, state));
    const outcome = task.deletedAt ? null : await updateTask(tx, userId, task, source, said, state, opts, now, !!known);
    const patch = { lastSeenAt: now, removedAt: null, evidence: c.evidence, evidenceLocation: { ...source.evidenceLocation, cancelled: true }, evidenceAt: d(c.evidenceAt) ?? source.evidenceAt };
    await tx.update(taskSources).set(patch).where(eq(taskSources.id, source.id));
    Object.assign(source, patch);
    const found = { taskId: task.id, title: task.title, matchedTitle: task.title };
    if (!outcome) results.push({ ...found, action: "skipped_deleted", note: "you deleted this task earlier" });
    else if (outcome.conflict) results.push({ ...found, action: "conflict", note: outcome.conflict, changes: outcome.applied });
    else results.push({ ...found, action: outcome.cancelled ? "cancelled" : "unchanged", changes: outcome.applied });
  }
  for (const action of ["conflict", "cancelled", "unchanged", "skipped_deleted"] as const) {
    const first = results.find((r) => r.action === action);
    if (first) return first;
  }
  return { action: "skipped_no_match", title: c.title, note: "no existing task to update" };
}

/**
 * The item was stored under an id an earlier extractor gave it: move that source row to the current
 * id (once), so the existing task is updated rather than removed and created again.
 */
async function adoptPreviousSource(tx: DB, c: Candidate, state: State, opts: IngestOptions): Promise<TaskSource | undefined> {
  for (const prev of c.previousExternalIds ?? []) {
    const old = state.sourceByIdentity.get(idKey(c.sourceType, prev));
    // Only this source's own row (an import has no integration; a sync adopts only its own items).
    if (!old || (opts.integrationId ?? null) !== (old.integrationId ?? null)) continue;
    await tx.update(taskSources).set({ externalId: c.externalId }).where(eq(taskSources.id, old.id));
    state.sourceByIdentity.delete(idKey(c.sourceType, prev));
    old.externalId = c.externalId;
    state.sourceByIdentity.set(idKey(c.sourceType, c.externalId), old);
    return old;
  }
  return undefined;
}

/**
 * The student corrected this item's date in import review. Record that the source said its own date
 * (so the unchanged page doesn't "change" it back on the next sync), and treat the student's date like
 * a manual edit: a real change at the source later becomes a conflict to confirm, not an overwrite.
 */
async function keepReviewedDates(tx: DB, c: Candidate, said: SourceDates, taskId: string, state: State) {
  const source = state.sourceByIdentity.get(idKey(c.sourceType, c.externalId));
  if (source && source.taskId === taskId) {
    const patch = { observedDueAt: d(said.dueAt), observedAllDay: said.dueAt ? !!said.allDay : null, observedLateDueAt: d(said.lateDueAt), observedLateAllDay: said.lateDueAt ? !!said.lateAllDay : null, observedReleaseAt: d(said.releaseAt), observedDateStatus: said.dateStatus };
    await tx.update(taskSources).set(patch).where(eq(taskSources.id, source.id));
    Object.assign(source, patch);
  }
  const task = state.tasks.find((t) => t.id === taskId);
  const dueEdited = !sameInstant(d(said.dueAt), d(c.dueAt)) || !sameInstant(d(said.startAt), d(c.startAt)) || (!!c.dueAt && !!said.allDay !== !!c.allDay);
  // Only when the task now carries the student's date (not when it became a conflict with another source).
  if (task && dueEdited && !task.dueLockedByUser && sameInstant(task.dueAt, d(c.dueAt))) {
    await tx.update(tasks).set({ dueLockedByUser: true }).where(eq(tasks.id, taskId));
    task.dueLockedByUser = true;
  }
  const lateEdited = !sameInstant(d(said.lateDueAt), d(c.lateDueAt)) || (!!c.lateDueAt && !!said.lateAllDay !== !!c.lateAllDay);
  if (task && lateEdited && sameInstant(task.lateDueAt, d(c.lateDueAt)) && task.lateAllDay === !!c.lateAllDay) {
    await tx.insert(taskChanges).values({
      userId: task.userId, taskId, field: "late_due_at", kind: "user", sourceType: "manual",
      oldValue: said.lateDueAt ?? null, newValue: c.lateDueAt ?? null,
      oldAllDay: said.lateDueAt ? !!said.lateAllDay : null, newAllDay: c.lateDueAt ? !!c.lateAllDay : null,
      evidence: "Edited in import review",
    });
  }
}

async function insertSource(tx: DB, userId: string, taskId: string, c: Candidate, opts: IngestOptions, now: Date, state: State): Promise<TaskSource> {
  const [row] = await tx
    .insert(taskSources)
    .values({
      userId,
      taskId,
      integrationId: opts.integrationId ?? null,
      importBatchId: opts.importBatchId ?? null,
      sourceType: c.sourceType,
      externalId: c.externalId,
      crossKeys: c.crossKeys ?? [],
      sourceUrl: c.sourceUrl ?? c.url ?? null,
      sourceLabel: c.sourceLabel ?? SOURCE_LABELS[c.sourceType],
      evidence: c.evidence,
      evidenceLocation: c.evidenceLocation ?? null,
      evidenceAt: d(c.evidenceAt),
      observedTitle: c.title,
      // observed* are written by touchSource after the decision, so the first observation is "new".
      observedDueAt: null,
      observedAllDay: null,
      observedLateDueAt: null,
      observedLateAllDay: null,
      observedReleaseAt: null,
      observedDateStatus: null,
      confidence: c.confidence,
      firstSeenAt: now,
      lastSeenAt: now,
    })
    .returning();
  state.sourceByIdentity.set(idKey(row.sourceType, row.externalId), row);
  if (!state.sourcesByTask.has(taskId)) state.sourcesByTask.set(taskId, []);
  state.sourcesByTask.get(taskId)!.push(row);
  return row;
}

async function touchSource(tx: DB, source: TaskSource, c: Candidate, now: Date) {
  const patch = {
    lastSeenAt: now,
    removedAt: null,
    observedTitle: c.title,
    observedDueAt: d(c.dueAt),
    observedAllDay: c.dueAt ? !!c.allDay : null,
    ...(c.sourceType !== "canvas_api" || c.lateDueAt !== undefined ? {
      observedLateDueAt: d(c.lateDueAt),
      observedLateAllDay: c.lateDueAt ? !!c.lateAllDay : null,
    } : {}),
    observedReleaseAt: d(c.releaseAt),
    observedDateStatus: c.dateStatus,
    evidence: c.evidence,
    evidenceLocation: c.evidenceLocation ?? source.evidenceLocation,
    evidenceAt: d(c.evidenceAt) ?? source.evidenceAt,
    confidence: c.confidence,
    crossKeys: [...new Set([...source.crossKeys, ...(c.crossKeys ?? [])])],
    sourceUrl: c.sourceUrl ?? c.url ?? source.sourceUrl,
  };
  await tx.update(taskSources).set(patch).where(eq(taskSources.id, source.id));
  Object.assign(source, patch);
}

async function createTask(tx: DB, userId: string, c: Candidate, title: string, courseId: string | null, state: State, opts: IngestOptions, now: Date, misplaced?: TaskSource): Promise<IngestItemResult> {
  // A week the term calendar bounds is a real range; a week without one, or no date at all, isn't.
  const needsReview = c.confidence < 0.6 || c.dateStatus === "tbd" || (c.dateStatus === "week_only" && !(c.startAt && c.endAt));
  const [row] = await tx
    .insert(tasks)
    .values({
      userId,
      courseId,
      title,
      normalizedTitle: normalizeTitle(title),
      taskNumber: c.number ?? extractNumber(title),
      type: c.type,
      requirement: c.requirement ?? "required",
      description: c.description ?? null,
      releaseAt: d(c.releaseAt),
      startAt: d(c.startAt),
      dueAt: d(c.dueAt),
      endAt: d(c.endAt),
      lateDueAt: d(c.lateDueAt),
      lateAllDay: !!c.lateDueAt && !!c.lateAllDay,
      allDay: c.allDay ?? false,
      timezone: c.timezone ?? state.timezone,
      dateStatus: c.dateStatus,
      dateText: c.dateText ?? null,
      submissionStatus: c.submissionStatus ?? "unknown",
      url: c.url ?? null,
      confidence: c.confidence,
      needsReview,
      seriesKey: c.seriesKey ?? null,
      isDemo: state.isDemo,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  state.tasks.push(row);
  let source = misplaced;
  if (source) {
    const oldTaskId = source.taskId;
    await tx.update(taskSources).set({ taskId: row.id }).where(eq(taskSources.id, source.id));
    state.sourcesByTask.set(oldTaskId, (state.sourcesByTask.get(oldTaskId) ?? []).filter(s => s.id !== misplaced!.id));
    source.taskId = row.id;
    state.sourcesByTask.set(row.id, [source]);
  } else {
    source = await insertSource(tx, userId, row.id, c, opts, now, state);
  }
  await touchSource(tx, source, c, now);
  await tx.update(tasks).set({ dueSourceId: source.id }).where(eq(tasks.id, row.id));
  row.dueSourceId = source.id;
  if (opts.notify && !opts.bulk) {
    await queueNotification(tx, userId, {
      kind: "new_task",
      taskId: row.id,
      title: `New: ${title}`,
      body: `${row.dueAt ? `${isScheduled(row) ? "Starts" : "Due"} ${fmtDue(row.dueAt, row.timezone, row.allDay)}` : row.dateText ?? "Date to be confirmed"} · from ${SOURCE_LABELS[c.sourceType]}`,
      url: `/tasks?task=${row.id}`,
      dedupeKey: `new:${row.id}`,
    });
  }
  return { action: "created", taskId: row.id, title };
}

interface UpdateOutcome {
  applied: string[];
  conflict?: string;
  cancelled?: boolean;
}

/** A deadline value's precision: true for a date with no time. Only for deadline fields; null otherwise. */
type Precision = { old: boolean | null; new: boolean | null };
const NO_PRECISION: Precision = { old: null, new: null };

async function recordChange(tx: DB, userId: string, task: Task, field: string, oldV: string | null, newV: string | null, source: TaskSource, c: Candidate, now: Date, precision = NO_PRECISION, kind: "auto" | "reread" = "auto") {
  await tx.insert(taskChanges).values({
    userId,
    taskId: task.id,
    field,
    oldValue: oldV,
    newValue: newV,
    oldAllDay: oldV === null ? null : precision.old,
    newAllDay: newV === null ? null : precision.new,
    kind,
    sourceType: c.sourceType,
    sourceId: source.id,
    evidence: c.evidence.slice(0, 1000),
    changedAt: now,
  });
}

async function retireDateProposal(tx: DB, task: Task, source: TaskSource, field: "due_at" | "late_due_at", now: Date) {
  await tx.update(taskConflicts).set({ status: "rejected", resolvedAt: now }).where(and(
    eq(taskConflicts.sourceId, source.id), eq(taskConflicts.taskId, task.id),
    eq(taskConflicts.field, field), eq(taskConflicts.status, "pending"),
  ));
}

async function addConflict(tx: DB, userId: string, task: Task, field: string, current: string | null, proposed: string | null, source: TaskSource, c: Candidate, reason: string, notify: boolean, precision = NO_PRECISION) {
  const allDay = { currentAllDay: current === null ? null : precision.old, proposedAllDay: proposed === null ? null : precision.new };
  const [existing] = await tx.select().from(taskConflicts)
    .where(and(eq(taskConflicts.taskId, task.id), eq(taskConflicts.field, field), eq(taskConflicts.status, "pending"), eq(taskConflicts.sourceId, source.id)));
  if (existing) {
    // Clients confirm by ID. Keep an ID only while the two choices it represents are unchanged.
    const unchanged = existing.currentValue === current && existing.proposedValue === proposed &&
      existing.currentAllDay === allDay.currentAllDay && existing.proposedAllDay === allDay.proposedAllDay;
    if (unchanged) {
      await tx.update(taskConflicts).set({ evidence: c.evidence.slice(0, 1000), reason }).where(eq(taskConflicts.id, existing.id));
      return;
    }
    await tx.update(taskConflicts).set({ status: "rejected", resolvedAt: new Date() }).where(eq(taskConflicts.id, existing.id));
  }
  await tx.insert(taskConflicts).values({
    userId,
    taskId: task.id,
    field,
    currentValue: current,
    proposedValue: proposed,
    ...allDay,
    sourceId: source.id,
    sourceType: c.sourceType,
    evidence: c.evidence.slice(0, 1000),
    reason,
  });
  if (notify) {
    await queueNotification(tx, userId, {
      kind: "conflict",
      taskId: task.id,
      title: `Check deadline: ${task.title}`,
      body: `${SOURCE_LABELS[c.sourceType]} says ${proposed ? fmtDue(new Date(proposed), task.timezone, !!allDay.proposedAllDay) : "something different"}, current is ${current ? fmtDue(new Date(current), task.timezone, !!allDay.currentAllDay) : "unset"}. ${reason}.`,
      url: `/tasks?task=${task.id}`,
      dedupeKey: `conflict:${task.id}:${field}:${proposed}`,
    });
  }
}

async function updateTask(tx: DB, userId: string, task: Task, source: TaskSource, c: Candidate, state: State, opts: IngestOptions, now: Date, knownSource: boolean): Promise<UpdateOutcome> {
  const out: UpdateOutcome = { applied: [] };
  const patch: Partial<Task> = {};
  const sources = state.sourcesByTask.get(task.id) ?? [];
  const owner = sources.find((s) => s.id === task.dueSourceId) ?? null;
  const tz = task.timezone;

  // ── Cancellation ──
  // A calendar keeps listing a cancelled entry. Only the first report is news: a student who brought
  // the task back, or kept it when asked, isn't overruled by the next sync.
  const wasCancelled = knownSource && source.evidenceLocation?.cancelled === true;
  if (c.intent === "cancellation") {
    if (task.lifecycle !== "cancelled" && !wasCancelled) {
      // A task the student changed (its date or its name) is theirs: a cancellation is put to them.
      const edited = task.dueLockedByUser || state.userNamedTasks.has(task.id);
      if (c.confidence >= 0.6 && !edited) {
        patch.lifecycle = "cancelled";
        await recordChange(tx, userId, task, "lifecycle", task.lifecycle, "cancelled", source, c, now);
        out.applied.push("cancelled");
        out.cancelled = true;
        if (opts.notify) {
          await queueNotification(tx, userId, {
            kind: "change",
            taskId: task.id,
            title: `Cancelled: ${task.title}`,
            body: `According to ${SOURCE_LABELS[c.sourceType]}: “${c.evidence.slice(0, 160)}”`,
            url: `/tasks?task=${task.id}`,
            dedupeKey: `cancel:${task.id}`,
          });
        }
      } else {
        await addConflict(tx, userId, task, "lifecycle", task.lifecycle, "cancelled", source, c, edited ? "cancelled at the source, edited by you" : "possible cancellation, low confidence", !!opts.notify);
        out.conflict = "possible cancellation needs your confirmation";
      }
    }
    await saveTask(tx, task, patch, now);
    return out;
  }

  // ── Due date ──
  let incomingDue = d(c.dueAt);
  if (incomingDue && c.inheritTime && task.dueAt && !task.allDay) incomingDue = applyInheritedTime(incomingDue, task.dueAt, tz);
  const observationChanged = !knownSource || !sameInstant(source.observedDueAt, d(c.dueAt)) || source.removedAt !== null;
  const withdrawnDue = !incomingDue && (
    (c.dateStatus === "week_only" && c.startAt && c.endAt) ||
    (c.dateStatus === "tbd" && STRUCTURED_SOURCES.includes(c.sourceType))
  );
  const confirmsCurrentDue = incomingDue && sameInstant(incomingDue, task.dueAt);
  if (knownSource && source.observedDueAt && observationChanged && (confirmsCurrentDue || withdrawnDue)) {
    await retireDateProposal(tx, task, source, "due_at", now);
  }
  // Whether the announcement that set this deadline moved it away from the date now coming in.
  const supersededByAnnouncement =
    !!incomingDue && !!owner && !!task.dueAt && !sameInstant(task.dueAt, incomingDue) && MESSAGE_SOURCES.includes(owner.sourceType as SourceType) &&
    (
      await tx
        .select({ old: taskChanges.oldValue })
        .from(taskChanges)
        .where(and(eq(taskChanges.taskId, task.id), eq(taskChanges.field, "due_at"), eq(taskChanges.sourceId, owner.id)))
    ).some((x) => x.old !== null && sameInstant(new Date(x.old), incomingDue));
  const decision = decideDueChange({
    currentDueAt: task.dueAt,
    incomingDueAt: incomingDue,
    incomingSource: c.sourceType as SourceType,
    incomingIntent: c.intent,
    incomingEvidenceAt: d(c.evidenceAt),
    incomingConfidence: c.confidence,
    sameSourceAsOwner: owner?.id === source.id,
    observationChanged,
    owner: owner ? { sourceType: owner.sourceType as SourceType, evidenceAt: owner.evidenceAt, isManual: owner.sourceType === "manual" } : null,
    lockedByUser: task.dueLockedByUser,
    clearsDate: !c.dueAt && !c.startAt && c.dateStatus === "tbd",
    supersededByAnnouncement,
  });
  if (decision.action === "apply" && !incomingDue && task.dueAt) {
    const old = task.dueAt;
    Object.assign(patch, linkedExamTimes(task, null, false));
    if (c.startAt === null) patch.startAt = null;
    if (c.endAt === null) patch.endAt = null;
    patch.dueAt = null;
    patch.dateStatus = "tbd";
    patch.dateText = c.dateText ?? null;
    await recordChange(tx, userId, task, "due_at", old.toISOString(), null, source, c, now, { old: task.allDay, new: null });
    out.applied.push(`due date removed (was ${fmtDue(old, tz, task.allDay)})`);
    if (opts.notify && task.status !== "done") {
      await queueNotification(tx, userId, {
        kind: "change",
        taskId: task.id,
        title: `Due date removed: ${task.title}`,
        body: `${SOURCE_LABELS[c.sourceType]} no longer lists a due date (it was ${fmtDue(old, tz, task.allDay)}). Reminders are paused until a date is set.`,
        url: `/tasks?task=${task.id}`,
        dedupeKey: `cleared:${task.id}:${old.toISOString()}`,
      });
    }
  } else if (decision.action === "apply" && incomingDue) {
    const old = task.dueAt;
    patch.dueAt = incomingDue;
    patch.dueSourceId = source.id;
    patch.dateStatus = c.dateStatus === "week_only" || c.dateStatus === "tbd" ? "confirmed" : c.dateStatus;
    patch.allDay = c.inheritTime && old ? task.allDay : c.allDay ?? false;
    patch.dateText = c.dateText ?? null;
    Object.assign(patch, linkedExamTimes(task, incomingDue, patch.allDay));
    if (c.startAt !== undefined || task.dateStatus === "week_only") patch.startAt = d(c.startAt);
    if (c.endAt !== undefined || task.dateStatus === "week_only") patch.endAt = d(c.endAt);
    else if (c.startAt !== undefined && !sameInstant(task.startAt, d(c.startAt)) && isScheduled(task)) {
      patch.endAt = retainedExamEnd(task, d(c.startAt), patch.allDay);
    }
    patch.needsReview = c.confidence < 0.6;
    // The same day and time read in another zone (the course's rather than the student's): the source
    // didn't change, only how its words were read, so the deadline moves without an alert. A date with
    // no time is named by its day in the zone it was read in, so the task takes that zone.
    const zone = c.timezone && c.timezone !== tz && DateTime.now().setZone(c.timezone).isValid ? c.timezone : tz;
    const rezoned = !!old && zone !== tz && !c.inheritTime && sameWallTime(old, tz, incomingDue, zone);
    if (zone !== tz && (rezoned || patch.allDay)) patch.timezone = zone;
    // The same event, once stored as due when it ends (or at midnight on its day).
    const unmoved = !!old && owner?.id === source.id && isEvent({ type: c.type, startAt: c.startAt ?? null, dueAt: c.dueAt ?? null, dateStatus: c.dateStatus })
      && ((sameInstant(task.startAt, incomingDue) && sameInstant(task.endAt, d(c.endAt))) || (!!c.allDay && DateTime.fromJSDate(old, { zone }).hasSame(DateTime.fromJSDate(incomingDue, { zone }), "day")));
    const reread = rezoned || unmoved;
    const newTz = patch.timezone ?? tz;
    await recordChange(tx, userId, task, "due_at", old?.toISOString() ?? null, incomingDue.toISOString(), source, c, now, { old: task.allDay, new: patch.allDay }, reread ? "reread" : "auto");
    out.applied.push(old ? `due date ${fmtDue(old, tz, task.allDay)} → ${fmtDue(incomingDue, newTz, patch.allDay)}` : `due date set to ${fmtDue(incomingDue, newTz, patch.allDay)}`);
    if (old && opts.notify && task.status !== "done" && !reread) {
      const later = incomingDue > old;
      await queueNotification(tx, userId, {
        kind: "change",
        taskId: task.id,
        title: `${isScheduled(task) ? "Moved" : later ? "Deadline extended" : "Deadline moved"}: ${task.title}`,
        body: `${fmtDue(old, tz, task.allDay)} → ${fmtDue(incomingDue, newTz, patch.allDay)} (${SOURCE_LABELS[c.sourceType]})`,
        url: `/tasks?task=${task.id}`,
        dedupeKey: `change:${task.id}:${incomingDue.toISOString()}`,
      });
    }
  } else if (decision.action === "conflict" && incomingDue) {
    await addConflict(tx, userId, task, "due_at", task.dueAt?.toISOString() ?? null, incomingDue.toISOString(), source, c, decision.reason, !!opts.notify, { old: task.allDay, new: c.inheritTime && task.dueAt ? task.allDay : !!c.allDay });
    out.conflict = decision.reason;
  } else if (!incomingDue && c.dateStatus === "week_only" && c.startAt && c.endAt &&
    owner?.id === source.id && !task.dueLockedByUser &&
    (task.dateStatus !== "week_only" || !sameInstant(task.startAt, d(c.startAt)) || !sameInstant(task.endAt, d(c.endAt)) || task.dateText !== (c.dateText ?? null))) {
    // A revised week replaces the previous schedule, including a precise date that was withdrawn.
    Object.assign(patch, { dueAt: null, startAt: d(c.startAt), endAt: d(c.endAt), dateStatus: "week_only", allDay: true, dateText: c.dateText ?? null });
    if (c.timezone) patch.timezone = c.timezone;
    if (task.dueAt) await recordChange(tx, userId, task, "due_at", task.dueAt.toISOString(), null, source, c, now, { old: task.allDay, new: null });
    out.applied.push("scheduled week changed");
  } else if (!task.dueAt && (task.startAt || task.endAt) && !incomingDue && !c.startAt && !c.endAt &&
    c.dateStatus === "tbd" && STRUCTURED_SOURCES.includes(c.sourceType) && owner?.id === source.id && !task.dueLockedByUser) {
    Object.assign(patch, { startAt: null, endAt: null, dateStatus: "tbd", dateText: c.dateText ?? null });
    out.applied.push("schedule removed");
  } else if (!task.dueAt && !incomingDue && (c.startAt || c.endAt) && !task.startAt && !task.endAt && !task.dueLockedByUser) {
    // Only a window is known on both sides — keep the window info.
    patch.startAt = d(c.startAt);
    patch.endAt = d(c.endAt);
    patch.dateText = c.dateText ?? task.dateText;
    if (c.dateStatus === "week_only") {
      patch.dateStatus = "week_only";
      patch.allDay = true;
    }
  } else if (
    decision.action === "ignore" && incomingDue && sameInstant(task.dueAt, incomingDue) && !task.dueLockedByUser && !c.inheritTime
    && (task.dateStatus === "time_assumed" || task.dateStatus === "derived") && c.dateStatus === "confirmed" && !c.allDay
  ) {
    // Same instant, now stated by a source (an assumed 11:59 PM the page states after all): the time
    // is confirmed. The deadline itself doesn't move, so no notification.
    patch.dateStatus = "confirmed";
    patch.allDay = false;
    out.applied.push(`time confirmed: ${fmtDue(incomingDue, tz)}`);
  }

  // The start or end can change while the date the task is listed under stays.
  if (decision.action === "ignore" && c.extractor === "structured" && incomingDue && sameInstant(task.dueAt, incomingDue) && owner?.id === source.id && !task.dueLockedByUser) {
    if (c.startAt !== undefined && !sameInstant(task.startAt, d(c.startAt)) && !["exam", "midterm", "final"].includes(task.type)) patch.startAt = d(c.startAt);
    // An end the student set isn't the one this source last gave, so it stays.
    const lastEnd = source.evidenceLocation?.endAt;
    const ownEnd = lastEnd === undefined ? c.startAt === null && sameInstant(task.endAt, task.dueAt) : sameInstant(task.endAt, d(lastEnd as string | null));
    if (c.endAt !== undefined && ownEnd && !sameInstant(task.endAt, d(c.endAt))) {
      patch.endAt = d(c.endAt);
      out.applied.push(c.endAt ? `ends ${fmtDue(d(c.endAt), tz, !!c.allDay)}` : "end time removed");
    }
  }

  // ── Late due date ──
  const incomingLate = d(c.lateDueAt);
  const withdrewLate = source.observedLateDueAt && (c.sourceType === "canvas_api"
    ? c.lateDueAt === null
    : patch.dueAt === null && patch.dateStatus === "tbd" && !incomingLate);
  if (withdrewLate) {
    await retireDateProposal(tx, task, source, "late_due_at", now);
    if (task.lateDueAt && sameInstant(task.lateDueAt, source.observedLateDueAt) &&
      !sources.some(s => s.id !== source.id && !s.removedAt && s.sourceType !== "manual" && sameInstant(s.observedLateDueAt, task.lateDueAt)) &&
      !(await lateEditedByStudent(tx, task.id, sources))) {
      patch.lateDueAt = null;
      patch.lateAllDay = false;
      await recordChange(tx, userId, task, "late_due_at", task.lateDueAt.toISOString(), null, source, c, now, { old: task.lateAllDay, new: null });
      out.applied.push("late deadline removed");
    }
  }
  if (knownSource && incomingLate && sameInstant(task.lateDueAt, incomingLate) && !sameInstant(source.observedLateDueAt, incomingLate)) {
    await retireDateProposal(tx, task, source, "late_due_at", now);
  }
  if (incomingLate && !sameInstant(task.lateDueAt, incomingLate)) {
    const lateObsChanged = !knownSource || !sameInstant(source.observedLateDueAt, incomingLate);
    const inAuth = SOURCE_AUTHORITY[c.sourceType];
    const ownerAuth = owner ? SOURCE_AUTHORITY[owner.sourceType as SourceType] : 0;
    if (lateObsChanged && await lateEditedByStudent(tx, task.id, sources)) {
      await addConflict(tx, userId, task, "late_due_at", task.lateDueAt?.toISOString() ?? null, incomingLate.toISOString(),
        source, c, "you edited the late deadline manually", !!opts.notify, { old: task.lateAllDay, new: !!c.lateAllDay });
      out.conflict = "you edited the late deadline manually";
    } else if (lateObsChanged && (!task.lateDueAt || inAuth >= ownerAuth || STRUCTURED_SOURCES.includes(c.sourceType))) {
      await recordChange(tx, userId, task, "late_due_at", task.lateDueAt?.toISOString() ?? null, incomingLate.toISOString(), source, c, now, { old: task.lateAllDay, new: !!c.lateAllDay });
      out.applied.push(`late deadline → ${fmtDue(incomingLate, tz, !!c.lateAllDay)}`);
      patch.lateDueAt = incomingLate;
      patch.lateAllDay = !!c.lateAllDay;
    }
  } else if (
    incomingLate && !!c.lateAllDay !== task.lateAllDay
    // Like a moved late deadline, only when what this source says changed: a student's own choice stays.
    && (!knownSource || !sameInstant(source.observedLateDueAt, incomingLate) || source.observedLateAllDay !== !!c.lateAllDay)
    && !(await lateEditedByStudent(tx, task.id, sources))
  ) {
    // The same late deadline, stated with a different precision. A stated time confirms a date-only late
    // deadline; a date with no time stops showing a time no source states.
    const timedElsewhere = sources.some((s) => s.id !== source.id && !s.removedAt && sameInstant(s.observedLateDueAt, incomingLate) && s.observedLateAllDay !== true);
    if (!c.lateAllDay || !timedElsewhere) {
      patch.lateAllDay = !!c.lateAllDay;
      out.applied.push(c.lateAllDay ? `late deadline has no stated time: ${fmtDue(incomingLate, tz, true)}` : `late deadline time confirmed: ${fmtDue(incomingLate, tz)}`);
    }
  }

  // ── Release date / misc fields ──
  const incomingRelease = d(c.releaseAt);
  if (incomingRelease && !sameInstant(task.releaseAt, incomingRelease) && (!task.releaseAt || STRUCTURED_SOURCES.includes(c.sourceType))) patch.releaseAt = incomingRelease;
  if (c.submissionStatus && c.submissionStatus !== "unknown" && c.submissionStatus !== task.submissionStatus) {
    const rank = (s: string) => ["unknown", "not_submitted", "missing", "late", "submitted", "graded", "excused"].indexOf(s);
    // Structured sources state the truth; emails can only move status forward (e.g. submitted).
    if (STRUCTURED_SOURCES.includes(c.sourceType) || rank(c.submissionStatus) > rank(task.submissionStatus)) {
      await recordChange(tx, userId, task, "submission_status", task.submissionStatus, c.submissionStatus, source, c, now);
      out.applied.push(`submission: ${c.submissionStatus}`);
      patch.submissionStatus = c.submissionStatus;
    }
  }
  const myAuth = SOURCE_AUTHORITY[c.sourceType];
  const otherMax = Math.max(0, ...sources.filter((s) => s.id !== source.id).map((s) => SOURCE_AUTHORITY[s.sourceType as SourceType]));
  const cleanTitle = stripCourseSuffix(c.title).title;
  if (!state.userNamedTasks.has(task.id) && myAuth > otherMax && cleanTitle && cleanTitle !== task.title && !sources.some((s) => s.sourceType === "manual")) {
    patch.title = cleanTitle;
    patch.normalizedTitle = normalizeTitle(cleanTitle);
    patch.taskNumber = c.number ?? extractNumber(cleanTitle) ?? task.taskNumber;
  }
  // What the source now says about whether the work is optional, from the source that names the task.
  if (c.requirement && c.requirement !== task.requirement && myAuth >= otherMax && !sources.some((s) => s.sourceType === "manual")) patch.requirement = c.requirement;
  if (c.url && (!task.url || myAuth > otherMax)) patch.url = c.url;
  if (c.description && !task.description) patch.description = c.description;
  if (!task.courseId && c.course) {
    const course = await resolveCourse(tx, userId, state.courses, c.course, { create: true, isDemo: state.isDemo, termId: state.termId });
    if (course) patch.courseId = course.id;
  }
  if (task.lifecycle === "removed_at_source" && source.removedAt) {
    patch.lifecycle = "active";
    await recordChange(tx, userId, task, "lifecycle", "removed_at_source", "active", source, c, now);
    out.applied.push("reappeared at source");
  }
  if (wasCancelled) {
    // The calendar entry is back on. A task this source cancelled comes back; one the student cancelled doesn't.
    await tx.update(taskConflicts).set({ status: "rejected", resolvedAt: now })
      .where(and(eq(taskConflicts.sourceId, source.id), eq(taskConflicts.taskId, task.id), eq(taskConflicts.field, "lifecycle"), eq(taskConflicts.status, "pending")));
    const [last] = await tx.select({ kind: taskChanges.kind, sourceId: taskChanges.sourceId }).from(taskChanges)
      .where(and(eq(taskChanges.taskId, task.id), eq(taskChanges.field, "lifecycle"))).orderBy(desc(taskChanges.changedAt), desc(taskChanges.id)).limit(1);
    if (task.lifecycle === "cancelled" && last?.kind !== "user" && last?.sourceId === source.id) {
      patch.lifecycle = "active";
      await recordChange(tx, userId, task, "lifecycle", "cancelled", "active", source, c, now);
      out.applied.push("no longer cancelled");
    }
  }
  patch.lastSyncedAt = now;
  await saveTask(tx, task, patch, now);
  return out;
}

/** The student set or cleared this task's late deadline themselves. */
async function lateEditedByStudent(tx: DB, taskId: string, sources: TaskSource[]): Promise<boolean> {
  const [row] = await tx.select({ kind: taskChanges.kind }).from(taskChanges)
    .where(and(eq(taskChanges.taskId, taskId), eq(taskChanges.field, "late_due_at"), inArray(taskChanges.kind, ["user", "conflict_resolved"])))
    .orderBy(desc(taskChanges.changedAt), desc(taskChanges.id)).limit(1);
  return row ? row.kind === "user" : sources.some(s => s.sourceType === "manual" && s.observedLateDueAt !== null);
}

async function saveTask(tx: DB, task: Task, patch: Partial<Task>, now: Date) {
  if (Object.keys(patch).length === 0) return;
  const material = Object.keys(patch).some((k) => k !== "lastSyncedAt");
  const full = material ? { ...patch, updatedAt: now } : patch;
  await tx.update(tasks).set(full).where(eq(tasks.id, task.id));
  Object.assign(task, full);
}

/**
 * Snapshot sources (Canvas ICS/API, Gradescope page, web pages) report everything they currently
 * contain. Items previously seen from this integration but now missing are marked removed — but
 * only inside the window the snapshot actually covers (Canvas ICS drops items older than 30 days).
 */
/** Sources of this integration that the latest snapshot no longer contains (within its window). */
export async function findMissing(
  db: DB,
  userId: string,
  args: { integrationId: string; sourceType: SourceType; seenExternalIds: string[]; seenUids?: string[]; window?: { start: Date; end: Date } },
): Promise<{ missing: Array<typeof taskSources.$inferSelect>; tracked: number }> {
  const rows = await db
    .select()
    .from(taskSources)
    .where(and(eq(taskSources.userId, userId), eq(taskSources.integrationId, args.integrationId), eq(taskSources.sourceType, args.sourceType), isNull(taskSources.removedAt)));
  const seen = new Set(args.seenExternalIds);
  const seenUids = new Set(args.seenUids);
  const inWindow = rows.filter((r) => {
    if (!args.window) return true;
    const at = r.observedDueAt;
    if (!at) return false;
    // Allow a 1-day margin at the edges of the feed window.
    return !(at.getTime() < args.window.start.getTime() + 86_400_000 || at.getTime() > args.window.end.getTime() - 86_400_000);
  });
  return { missing: inWindow.filter((r) => !seen.has(r.externalId) && !(seenUids.size && seenUids.has(calendarEntry(r)?.uid ?? ""))), tracked: inWindow.length };
}

/**
 * A page read by a better extractor can give an item a new id: a fuller title ("Project Report" →
 * "Project Report Checkpoint"), or a new position among items of the same name. An item that
 * disappears while one with the same (or a fuller) title and the exact same due time appears in the
 * same sync is that item: its source moves to the new id instead of the task being removed and
 * suggested again. Only unambiguous one-to-one pairs, only for sources read from pages.
 */
export async function adoptRenamedSources(
  db: DB,
  userId: string,
  args: { integrationId: string; sourceType: SourceType; candidates: Candidate[]; seenExternalIds: string[] },
): Promise<number> {
  if (args.sourceType !== "web" && args.sourceType !== "github") return 0;
  const rows = await db
    .select()
    .from(taskSources)
    .where(and(eq(taskSources.userId, userId), eq(taskSources.integrationId, args.integrationId), eq(taskSources.sourceType, args.sourceType), isNull(taskSources.removedAt)));
  const seen = new Set(args.seenExternalIds);
  const missing = rows.filter((r) => !seen.has(r.externalId) && r.observedDueAt && r.observedTitle);
  if (!missing.length) return 0;
  const ids = [...new Set(args.candidates.map((c) => c.externalId))];
  const taken = new Set(
    ids.length
      ? (await db.select({ externalId: taskSources.externalId }).from(taskSources).where(and(eq(taskSources.userId, userId), eq(taskSources.sourceType, args.sourceType), inArray(taskSources.externalId, ids)))).map((r) => r.externalId)
      : [],
  );
  const known = new Set(rows.map((r) => r.externalId));
  const fresh = args.candidates.filter((c) => c.dueAt && !taken.has(c.externalId) && !(c.previousExternalIds ?? []).some((p) => known.has(p)));
  const tokens = (t: string) => normalizeTitle(t).split(" ").filter(Boolean);
  const options: Array<{ c: Candidate; m: TaskSource; rank: number }> = [];
  for (const c of fresh) {
    const ct = tokens(c.title);
    const cn = extractNumber(c.title);
    for (const m of missing) {
      if (Math.abs(m.observedDueAt!.getTime() - Date.parse(c.dueAt!)) >= 60_000) continue;
      if ((extractNumber(m.observedTitle!) ?? null) !== (cn ?? null)) continue;
      const mt = tokens(m.observedTitle!);
      if (!mt.length || !mt.every((t) => ct.includes(t))) continue;
      // The same title beats a contained one; a longer contained title beats a shorter one.
      options.push({ c, m, rank: (mt.length === ct.length ? 100 : 0) + mt.length });
    }
  }
  const best = (xs: typeof options) => {
    const sorted = [...xs].sort((a, b) => b.rank - a.rank);
    return sorted.length && (sorted.length === 1 || sorted[1].rank < sorted[0].rank) ? sorted[0] : null;
  };
  let adopted = 0;
  for (const c of fresh) {
    const mine = best(options.filter((o) => o.c === c));
    if (!mine || best(options.filter((o) => o.m === mine.m))?.c !== c) continue;
    await db.update(taskSources).set({ externalId: c.externalId }).where(eq(taskSources.id, mine.m.id));
    adopted++;
  }
  return adopted;
}

export async function markMissingAsRemoved(
  db: DB,
  userId: string,
  args: { integrationId: string; sourceType: SourceType; seenExternalIds: string[]; seenUids?: string[]; window?: { start: Date; end: Date }; notify: boolean; now?: Date; only?: string[] },
): Promise<number> {
  const now = args.now ?? new Date();
  const only = args.only ? new Set(args.only) : null;
  const missing = (await findMissing(db, userId, args)).missing.filter((m) => !only || only.has(m.externalId));
  if (missing.length === 0) return 0;
  await db.update(taskSources).set({ removedAt: now }).where(inArray(taskSources.id, missing.map((m) => m.id)));
  let removed = 0;
  const taskIds = [...new Set(missing.map((m) => m.taskId))];
  for (const taskId of taskIds) {
    const all = await db.select().from(taskSources).where(eq(taskSources.taskId, taskId));
    const active = all.filter((s) => !s.removedAt);
    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task || task.deletedAt || task.lifecycle !== "active") continue;
    // A task the student changed stays as they left it: only the source's link to it ends. Notes and
    // reminders of their own count too (only Canvas gives a description; its own stays removable).
    if (task.dueLockedByUser || task.reminderOffsets !== null) continue;
    if (task.description && !all.some((x) => x.sourceType === "canvas_api")) continue;
    const [edit] = await db.select({ id: taskChanges.id }).from(taskChanges).where(and(eq(taskChanges.taskId, taskId), eq(taskChanges.kind, "user"), ne(taskChanges.field, "status"))).limit(1);
    if (edit) continue;
    if (active.length === 0) {
      await db.update(tasks).set({ lifecycle: "removed_at_source", updatedAt: now }).where(eq(tasks.id, taskId));
      const src = missing.find((m) => m.taskId === taskId)!;
      await db.insert(taskChanges).values({
        userId,
        taskId,
        field: "lifecycle",
        oldValue: "active",
        newValue: "removed_at_source",
        kind: "auto",
        sourceType: args.sourceType,
        sourceId: src.id,
        evidence: `No longer present in ${SOURCE_LABELS[args.sourceType]}.`,
        changedAt: now,
      });
      if (args.notify && task.status !== "done") {
        await queueNotification(db, userId, {
          kind: "change",
          taskId,
          title: `Removed at source: ${task.title}`,
          body: `This item disappeared from ${SOURCE_LABELS[args.sourceType]} — it may have been deleted or unpublished. Reminders are paused; restore it from the task page if needed.`,
          url: `/tasks?task=${taskId}`,
          dedupeKey: `removed:${taskId}:${now.toISOString().slice(0, 10)}`,
        });
      }
      removed++;
    }
  }
  return removed;
}
