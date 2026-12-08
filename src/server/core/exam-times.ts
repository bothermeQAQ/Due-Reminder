import { DateTime } from "luxon";
import { isExamLike } from "@/lib/task-rules";
import type { Task } from "../db/schema";

type ExamSchedule = Pick<Task, "type" | "startAt" | "endAt" | "dueAt" | "timezone">;

/** Keep a stated end only while it can still describe the edited sitting. */
export function retainedExamEnd(task: ExamSchedule, start: Date | null, allDay: boolean): Date | null {
  if (!task.startAt || !start || allDay || !task.endAt || task.endAt <= start) return null;
  const zone = task.timezone;
  return DateTime.fromJSDate(task.startAt, { zone }).hasSame(DateTime.fromJSDate(start, { zone }), "day") ? task.endAt : null;
}

/** A scheduled exam often stores the same instant as its start and deadline. Keep the two
 * together on reschedule. A take-home exam with a separate hand-in time keeps its start. */
export function linkedExamTimes(task: ExamSchedule, dueAt: Date | null, allDay: boolean) {
  if (!isExamLike(task) || !task.startAt || task.startAt.getTime() !== task.dueAt?.getTime()) return {};
  return { startAt: dueAt, endAt: retainedExamEnd(task, dueAt, allDay) };
}
