/**
 * Source-independent domain types. Every adapter (Canvas, Gmail, PDF, web…) converts what it reads
 * into `Candidate`s; the ingest engine is the only code that turns candidates into tasks.
 */
import { z } from "zod";

export const TASK_TYPES = [
  "assignment",
  "homework",
  "quiz",
  "exam",
  "midterm",
  "final",
  "project",
  "presentation",
  "paper",
  "reading",
  "lab",
  "discussion",
  "other",
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const EXAM_TYPES: readonly TaskType[] = ["exam", "midterm", "final", "quiz"];

export const DATE_STATUSES = ["confirmed", "time_assumed", "derived", "week_only", "tbd"] as const;
export type DateStatus = (typeof DATE_STATUSES)[number];

export const SUBMISSION_STATUSES = ["unknown", "not_submitted", "submitted", "graded", "late", "missing", "excused"] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export const SOURCE_TYPES = [
  "canvas_ics",
  "canvas_api",
  "gradescope_import",
  "gradescope_email",
  "gmail",
  "email_file",
  "email_text",
  "schedule_table",
  "class_post",
  "syllabus_pdf",
  "syllabus_text",
  "web",
  "github",
  "manual",
  "demo",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const SOURCE_LABELS: Record<SourceType, string> = {
  canvas_ics: "Canvas calendar feed",
  canvas_api: "Canvas API",
  gradescope_import: "Gradescope page import",
  gradescope_email: "Gradescope email",
  gmail: "Gmail",
  email_file: "Email file (.eml)",
  email_text: "Pasted email",
  schedule_table: "Schedule spreadsheet",
  class_post: "Class announcement",
  syllabus_pdf: "Syllabus PDF",
  syllabus_text: "Syllabus text",
  web: "Course website",
  github: "GitHub",
  manual: "Added manually",
  demo: "Sample",
};

/** What an email/announcement says about a task. */
export const INTENTS = ["new", "reminder", "change", "extension", "cancellation", "submission", "info"] as const;
export type Intent = (typeof INTENTS)[number];

export const candidateSchema = z.object({
  sourceType: z.enum(SOURCE_TYPES),
  externalId: z.string().min(1).max(500),
  /**
   * Ids this item had under an earlier extractor ("Quiz" before it was recognised as "Quiz 1" of a
   * series). A source still stored under one of them is moved to `externalId` instead of being
   * treated as removed, so the student's task, edits and reminders carry over.
   */
  previousExternalIds: z.array(z.string().min(1).max(500)).max(5).optional(),
  crossKeys: z.array(z.string()).optional(),
  course: z
    .object({
      code: z.string().max(60).nullish(),
      name: z.string().max(200).nullish(),
      canvasCourseId: z.string().max(40).nullish(),
      gradescopeCourseId: z.string().max(40).nullish(),
      aliases: z.array(z.string().max(120)).optional(),
    })
    .nullish(),
  title: z.string().min(1).max(300),
  type: z.enum(TASK_TYPES),
  number: z.string().max(20).nullish(),
  description: z.string().max(5000).nullish(),
  releaseAt: z.string().datetime({ offset: true }).nullish(),
  startAt: z.string().datetime({ offset: true }).nullish(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  endAt: z.string().datetime({ offset: true }).nullish(),
  lateDueAt: z.string().datetime({ offset: true }).nullish(),
  allDay: z.boolean().optional(),
  /** The late deadline's source gave a date but no time: lateDueAt holds the end of that day (as allDay does for dueAt). */
  lateAllDay: z.boolean().optional(),
  timezone: z.string().max(64).optional(),
  dateStatus: z.enum(DATE_STATUSES),
  dateText: z.string().max(200).nullish(),
  url: z.string().max(2000).nullish(),
  submissionStatus: z.enum(SUBMISSION_STATUSES).optional(),
  intent: z.enum(INTENTS).optional(),
  previousDueAt: z.string().datetime({ offset: true }).nullish(),
  /** A change message gave a new date without a time ("extended to Sunday"): keep the task's time of day. */
  inheritTime: z.boolean().optional(),
  evidence: z.string().max(2000),
  evidenceLocation: z.record(z.string(), z.unknown()).optional(),
  evidenceAt: z.string().datetime({ offset: true }).nullish(),
  sourceUrl: z.string().max(2000).nullish(),
  sourceLabel: z.string().max(300).optional(),
  confidence: z.number().min(0).max(1),
  seriesKey: z.string().max(200).nullish(),
  warnings: z.array(z.string()).optional(),
  /** Which extractor produced it: deterministic rules, structured platform data, or validated semantic extraction. "ai" is the retired prototype. */
  extractor: z.enum(["rules", "structured", "semantic", "ai"]).optional(),
  /** Optional work ("redemption quiz") and work that applies only if a condition holds. Never auto-imported. */
  requirement: z.enum(["required", "optional", "conditional"]).optional(),
  /** The condition of a conditional obligation, in the source's words. */
  condition: z.string().max(300).nullish(),
});

export type Candidate = z.infer<typeof candidateSchema>;

/** Result of running one adapter. */
export interface AdapterResult {
  candidates: Candidate[];
  /** External ids seen in a full snapshot (for removal detection); undefined = not a snapshot. */
  snapshotIds?: string[];
  /** Calendar entries still listed whose meetings aren't in snapshotIds: a series cancelled as a whole, or an entry that couldn't be read. */
  snapshotUids?: string[];
  /** Items whose removal may be inferred only inside this window (Canvas ICS: -30d…+366d). */
  snapshotWindow?: { start: Date; end: Date };
  warnings: string[];
  meta?: Record<string, unknown>;
}

export interface TermInfo {
  name: string;
  startDate: string; // yyyy-mm-dd
  endDate: string;
  week1Start?: string | null;
  finalsStart?: string | null;
  finalsEnd?: string | null;
  timezone: string;
  /** Days with no classes ("Veterans Day"), as the school's calendar lists them. */
  holidays?: Array<{ date: string; name: string }> | null;
}
