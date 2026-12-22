/** Small counts for navigation (sidebar, tab bar, page titles). */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { integrations, notifications, taskConflicts, type User } from "../db/schema";
import { pendingReviewCount } from "./imports";
import { loadTaskDTOs } from "./tasks";
import { eventTime, isOpen, isOverdue } from "@/lib/task-rules";
import type { SummaryDTO } from "@/lib/types";
import { chatUnreadTotal } from "../community/rooms";
import { staffCounts } from "../community/review";
import { staffScope } from "../community/access";

export async function getSummary(db: DB, user: User): Promise<SummaryDTO> {
  const now = DateTime.now().setZone(user.timezone);
  const sod = now.startOf("day").toMillis();
  const eod = now.endOf("day").toMillis();
  const open = (await loadTaskDTOs(db, user.id)).filter((t) => isOpen(t) && !t.course?.archived);
  const today = open.filter((t) => {
    const at = eventTime(t);
    return at !== null && at >= sod && at <= eod;
  }).length;
  const overdue = open.filter((t) => isOverdue(t, now.toMillis()) && (eventTime(t) ?? 0) < sod).length;
  const [{ n: unread }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));
  const [{ n: conflicts }] = await db.select({ n: sql<number>`count(*)::int` }).from(taskConflicts).where(and(eq(taskConflicts.userId, user.id), eq(taskConflicts.status, "pending")));
  const problems = await db
    .select({ id: integrations.id, label: integrations.label, status: integrations.status })
    .from(integrations)
    .where(and(eq(integrations.userId, user.id), inArray(integrations.status, ["error", "authorization_required"])));
  const scope = await staffScope(db, user);
  const staff = scope ? await staffCounts(db, scope, user.id) : null;
  return {
    today,
    overdue,
    review: await pendingReviewCount(db, user.id),
    conflicts: Number(conflicts),
    unread: Number(unread),
    sourceProblems: problems,
    chatUnread: await chatUnreadTotal(db, user),
    staffQueue: staff ? staff.requests + staff.reports + staff.held : null,
  };
}
