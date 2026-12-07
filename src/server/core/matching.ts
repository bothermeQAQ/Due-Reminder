/**
 * Cross-source matching and conflict policy. Pure functions so they can be unit tested without a
 * database; the ingest engine feeds them the user's current tasks.
 */
import { extractNumber, identityTokens, normalizeTitle, stripCourseSuffix, tokenContainment, tokenSimilarity, typeFamily, typesCompatible } from "./normalize";
import type { Candidate, Intent, SourceType, TaskType } from "./types";

/** How much we trust each source's statement about a deadline. */
export const SOURCE_AUTHORITY: Record<SourceType, number> = {
  manual: 100,
  canvas_api: 90,
  canvas_ics: 85,
  gradescope_import: 85,
  web: 70,
  github: 70,
  gmail: 65,
  email_file: 65,
  email_text: 60,
  gradescope_email: 60,
  schedule_table: 55,
  class_post: 60,
  syllabus_pdf: 50,
  syllabus_text: 50,
  demo: 50,
};

/** Sources that report the platform's current state (snapshots), not a one-off message. */
export const STRUCTURED_SOURCES: SourceType[] = ["canvas_api", "canvas_ics", "gradescope_import"];
export const MESSAGE_SOURCES: SourceType[] = ["class_post", "gmail", "email_file", "email_text", "gradescope_email"];

export interface MatchableTask {
  id: string;
  courseId: string | null;
  title: string;
  normalizedTitle: string;
  taskNumber: string | null;
  type: TaskType;
  dueAt: Date | null;
  deletedAt: Date | null;
  crossKeys: string[];
  seriesKey?: string | null;
}

export interface MatchResult {
  task: MatchableTask;
  score: number;
  reasons: string[];
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export function distinctCanvasAssignments(left: string[], right: string[]): boolean {
  return left.some(key => {
    const scope = key.match(/^(canvas:[^:]+:assignment:)\d+$/)?.[1];
    return scope && !right.includes(key) && right.some(other => other.startsWith(scope));
  });
}

const SERIES_ITEM = /^(.*?)\b(assignment|homework|problem set|project|lab|quiz|exam|midterm|paper|essay|worksheet|reading|report|presentation|milestone|checkpoint)\s+\d/;

/**
 * Two numbered series of the same kind told apart by a qualifier ("Methodology Assignment 2" and
 * "Participation Assignment 2", "Written Homework 3" and "Online Homework 3"): never the same item.
 * Takes normalized titles.
 */
export function differentSeries(a: string, b: string): boolean {
  const ma = SERIES_ITEM.exec(a);
  const mb = SERIES_ITEM.exec(b);
  if (!ma || !mb || ma[2] !== mb[2]) return false;
  const qa = identityTokens(ma[1]);
  const qb = identityTokens(mb[1]);
  return qa.length > 0 && qb.length > 0 && !qa.some((t) => qb.includes(t));
}

/**
 * Whether two readings of one source name the same item, from the titles alone: identical once
 * normalized, or the same number where one title only adds a subtitle ("Assignment 01" and
 * "Assignment 01: The Haunted Server"). Words before the item word are part of its name:
 * "Redemption Quiz 1" is not "Quiz 1".
 */
export function sameItemTitle(a: { title: string; type: TaskType }, b: { title: string; type: TaskType }): boolean {
  const ta = stripCourseSuffix(a.title).title;
  const tb = stripCourseSuffix(b.title).title;
  const na = normalizeTitle(ta);
  const nb = normalizeTitle(tb);
  if (na === nb) return true;
  if (!typesCompatible(a.type, b.type)) return false;
  const sa = SERIES_ITEM.exec(na);
  const sb = SERIES_ITEM.exec(nb);
  if (sa && sb && (sa[2] !== sb[2] || identityTokens(sa[1]).join(" ") !== identityTokens(sb[1]).join(" "))) return false;
  const xa = extractNumber(ta);
  return !!xa && xa === extractNumber(tb) && subtitleOnly(na, nb);
}

/**
 * Normalized titles that differ only by words after the shorter one ("assignment 08" and "assignment
 * 08 the haunted server"). Words added before or inside it name another item: "weekly quiz
 * redemption 1" is not "quiz 1".
 */
function subtitleOnly(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long === short || long.startsWith(`${short} `);
}

/**
 * Score how likely `cand` describes `task`. Returns null if they can't be the same item
 * (different course, different number, incompatible type).
 */
export function scoreMatch(
  cand: { title: string; type: TaskType; number?: string | null; dueAt?: string | null; crossKeys?: string[]; intent?: Intent; seriesKey?: string | null },
  candCourseId: string | null,
  task: MatchableTask,
): MatchResult | null {
  const reasons: string[] = [];
  // Instances of the same recurring series are distinct items unless they fall on the same day.
  if (cand.seriesKey && task.seriesKey && cand.seriesKey === task.seriesKey) {
    if (!cand.dueAt || !task.dueAt || Math.abs(new Date(cand.dueAt).getTime() - task.dueAt.getTime()) > 86_400_000) return null;
  }
  if (cand.crossKeys?.length && task.crossKeys.length) {
    if (distinctCanvasAssignments(cand.crossKeys, task.crossKeys)) return null;
    const shared = cand.crossKeys.find((k) => task.crossKeys.includes(k));
    if (shared) return { task, score: 1, reasons: [`same id (${shared})`] };
  }
  if (candCourseId && task.courseId && candCourseId !== task.courseId) return null;
  const candTitle = stripCourseSuffix(cand.title).title;
  const nc = normalizeTitle(candTitle);
  if (differentSeries(nc, task.normalizedTitle)) return null;
  const cn = cand.number ?? extractNumber(candTitle);
  const tn = task.taskNumber ?? extractNumber(task.title);
  if (cn && tn && cn.toLowerCase() !== tn.toLowerCase()) return null;
  if (!typesCompatible(cand.type, task.type)) return null;

  const sim = tokenSimilarity(nc, task.normalizedTitle);
  let score: number;
  if (nc === task.normalizedTitle) {
    score = 0.85;
    reasons.push("identical title");
  } else if (cn && tn) {
    // Same number: a title that only adds/omits a subtitle ("Assignment 08" vs "Assignment 08: SSH") is the same item.
    // Other added words ("Weekly Quiz Redemption 1" next to "Quiz 1") name the same item only on the same day ("Guided Project 1").
    if (!subtitleOnly(nc, task.normalizedTitle) && cand.dueAt && task.dueAt && Math.abs(new Date(cand.dueAt).getTime() - task.dueAt.getTime()) >= DAY) return null;
    const s2 = Math.max(sim, tokenContainment(nc, task.normalizedTitle));
    score = 0.45 + 0.3 * s2 + (typeFamily(cand.type) === typeFamily(task.type) ? 0.15 : 0);
    reasons.push(`same number ${cn}`, `title similarity ${s2.toFixed(2)}`);
  } else if (cn || tn) {
    // One side numbered, the other not ("Project" vs "Project 2"): weak.
    score = 0.35 * sim;
    reasons.push(`title similarity ${sim.toFixed(2)} (number on one side only)`);
  } else {
    score = 0.75 * sim + (cand.type === task.type ? 0.05 : 0);
    reasons.push(`title similarity ${sim.toFixed(2)}`);
  }

  const isChange = cand.intent === "extension" || cand.intent === "change" || cand.intent === "cancellation";
  if (cand.dueAt && task.dueAt && !isChange) {
    const delta = Math.abs(new Date(cand.dueAt).getTime() - task.dueAt.getTime());
    if (delta < HOUR) {
      score += 0.2;
      reasons.push("same due time");
    } else if (delta < DAY) {
      score += 0.1;
      reasons.push("due within a day");
    } else if (delta < 4 * DAY) {
      score += 0.0;
    } else {
      score -= 0.2;
      reasons.push("due dates far apart");
    }
  }
  if (!candCourseId || !task.courseId) {
    score -= 0.1;
    reasons.push("course unknown on one side");
  }
  return { task, score: Math.min(0.99, Math.max(0, score)), reasons };
}

export const AUTO_MATCH_THRESHOLD = 0.7;
export const POSSIBLE_MATCH_THRESHOLD = 0.5;

export function bestMatch(
  cand: Parameters<typeof scoreMatch>[0],
  candCourseId: string | null,
  tasks: MatchableTask[],
): { match: MatchResult | null; possible: MatchResult | null; ambiguous: boolean } {
  const scored = tasks
    .map((t) => scoreMatch(cand, candCourseId, t))
    .filter((r): r is MatchResult => r !== null)
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top) return { match: null, possible: null, ambiguous: false };
  if (top.score >= 1) return { match: top, possible: null, ambiguous: false };
  // Two equally good candidates (e.g. "Homework 1" in two courses while the email names no course).
  const second = scored[1];
  const ambiguous = !!second && second.score >= AUTO_MATCH_THRESHOLD && top.score - second.score < 0.05 && second.task.courseId !== top.task.courseId;
  if (ambiguous) return { match: null, possible: top, ambiguous: true };
  if (top.score >= AUTO_MATCH_THRESHOLD) return { match: top, possible: null, ambiguous: false };
  if (top.score >= POSSIBLE_MATCH_THRESHOLD) return { match: null, possible: top, ambiguous: false };
  return { match: null, possible: null, ambiguous: false };
}

export interface DueOwner {
  sourceType: SourceType;
  evidenceAt: Date | null;
  isManual: boolean;
}

export type DueDecision = { action: "apply" | "ignore" | "conflict"; reason: string };

/**
 * Decide what to do when a source reports a due date different from the task's current one.
 * Core principle: only *new information* moves a deadline. A snapshot source repeating a value it
 * already reported never overrides a newer, more specific statement (e.g. an instructor's
 * extension email), and anything we can't decide safely becomes a user-visible conflict.
 */
export function decideDueChange(input: {
  currentDueAt: Date | null;
  incomingDueAt: Date | null;
  incomingSource: SourceType;
  incomingIntent?: Intent;
  incomingEvidenceAt: Date | null;
  incomingConfidence: number;
  /** The incoming source row already owns the task's due date. */
  sameSourceAsOwner: boolean;
  /** This source's observation differs from what it reported last time (or it's new). */
  observationChanged: boolean;
  owner: DueOwner | null;
  lockedByUser: boolean;
  /** The source explicitly reports "no due date" now (e.g. Canvas due_at: null), not just "unknown". */
  clearsDate?: boolean;
  /** An announcement (an extension email, a class post) already moved this deadline away from the incoming date. */
  supersededByAnnouncement?: boolean;
}): DueDecision {
  const { currentDueAt, incomingDueAt } = input;
  if (!incomingDueAt) {
    // A platform that set this deadline and now says there is none (the instructor removed it).
    // Keeping the old date would keep reminding the student about a deadline that no longer exists.
    if (input.clearsDate && currentDueAt && input.observationChanged && input.sameSourceAsOwner && STRUCTURED_SOURCES.includes(input.incomingSource)) {
      return input.lockedByUser ? { action: "ignore", reason: "you set this deadline yourself" } : { action: "apply", reason: "the platform removed the due date" };
    }
    return { action: "ignore", reason: "incoming item has no concrete date" };
  }
  if (currentDueAt && Math.abs(currentDueAt.getTime() - incomingDueAt.getTime()) < 60_000) return { action: "ignore", reason: "same date" };
  if (!input.observationChanged) return { action: "ignore", reason: "source repeated a value it already reported" };
  if (input.lockedByUser) return { action: "conflict", reason: "you edited this deadline manually" };
  if (!currentDueAt) return { action: "apply", reason: "first concrete date for this task" };
  if (input.sameSourceAsOwner) return { action: "apply", reason: "the source that set this deadline updated it" };

  const inAuth = SOURCE_AUTHORITY[input.incomingSource];
  const ownerAuth = input.owner ? SOURCE_AUTHORITY[input.owner.sourceType] : 0;
  const isChangeMsg = input.incomingIntent === "extension" || input.incomingIntent === "change";
  const ownerTime = input.owner?.evidenceAt?.getTime() ?? null;
  const inTime = input.incomingEvidenceAt?.getTime() ?? null;
  const newerThanOwner = ownerTime === null || (inTime !== null && inTime > ownerTime);

  // A syllabus or course page restating the date an announcement replaced: not new information. A
  // platform still showing it is handled below, as the platform may have been changed back.
  if (input.supersededByAnnouncement && !isChangeMsg && !STRUCTURED_SOURCES.includes(input.incomingSource)) {
    return { action: "ignore", reason: "an announcement already moved the deadline from this date" };
  }
  if (isChangeMsg) {
    if (input.incomingConfidence < 0.6) return { action: "conflict", reason: "possible deadline change, low confidence" };
    if (newerThanOwner) return { action: "apply", reason: "newer announcement changed the deadline" };
    return { action: "conflict", reason: "change notice is older than the current deadline's source" };
  }
  if (STRUCTURED_SOURCES.includes(input.incomingSource)) {
    if (input.owner && !STRUCTURED_SOURCES.includes(input.owner.sourceType) && !newerThanOwner && MESSAGE_SOURCES.includes(input.owner.sourceType)) {
      return { action: "conflict", reason: "platform still shows an older date than a later announcement" };
    }
    if (inAuth >= ownerAuth) return { action: "apply", reason: "platform data updated the deadline" };
    return { action: "conflict", reason: "platform date differs from a manual edit" };
  }
  if (inAuth > ownerAuth && input.incomingConfidence >= 0.7) return { action: "apply", reason: "more authoritative source" };
  if (input.incomingConfidence < 0.5) return { action: "ignore", reason: "low-confidence mention" };
  return { action: "conflict", reason: "sources disagree on the deadline" };
}
