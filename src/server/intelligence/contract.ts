/**
 * The semantic extraction contract: what a language model must return when it reads a course
 * source. It describes what the source says, not what Due Reminder should store.
 *
 * The model understands; deterministic code decides. The contract therefore carries no computed
 * dates: a model reports an explicit date only when the source writes one, and describes
 * everything else ("every Friday", "Week 3", "the week after each quiz") as a rule that
 * recurrence.ts and dates.ts resolve. Every obligation quotes its evidence, and validate.ts checks
 * every field before anything reaches the ingest engine.
 *
 * Versioned with CONTRACT_VERSION. A breaking change needs a new version, a new schema and an
 * update to the instructions.
 */
import { z } from "zod";
import { TASK_TYPES } from "../core/types";
import { CONTRACT_VERSION } from "./versions";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be HH:mm (24-hour)");
const weekday = z.number().int().min(0).max(6); // 0 = Monday … 6 = Sunday
const week = z.number().int().min(0).max(30);

export const REQUIREMENTS = ["required", "optional", "conditional"] as const;
export const RESOLUTIONS = ["explicit", "derived", "unresolved"] as const;
export const PRECISIONS = ["datetime", "date", "week", "term", "none"] as const;
export const LIFECYCLES = ["scheduled", "tentative", "cancelled"] as const;
/** Where a time of day comes from. "none": the source gives no time (never assume 11:59 PM). */
export const TIME_BASES = ["stated", "course_policy", "meeting", "none"] as const;
export const CHANGE_KINDS = ["extension", "reschedule", "cancellation", "new_exception"] as const;

export const evidenceSchema = z.object({
  /** The document id given in the request ("D1"). */
  document: z.string().min(1).max(20),
  /** Exact words from that document. Validation rejects quotes that are not in it. */
  quote: z.string().min(3).max(600),
  /** Heading path or page, as shown in the request. */
  section: z.string().max(200).nullish(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

/** A moment the source writes down: a date, and a time only if the source gives one. */
export const pointSchema = z.object({
  date: isoDate,
  time: clock.nullish(),
  timeBasis: z.enum(TIME_BASES).default("none"),
});
export type Point = z.infer<typeof pointSchema>;

/** A time taken from a class meeting ("at the beginning of discussion"). */
export const meetingRefSchema = z.object({
  meeting: z.string().min(1).max(80),
  at: z.enum(["start", "end", "during"]),
});

export const recurrenceSchema = z.object({
  frequency: z.enum(["weekly", "daily"]),
  /** Every N weeks / days. */
  interval: z.number().int().min(1).max(4).default(1),
  weekdays: z.array(weekday).max(7).default([]),
  time: clock.nullish(),
  timeBasis: z.enum(TIME_BASES).default("none"),
  meeting: meetingRefSchema.nullish(),
  durationMinutes: z.number().int().min(1).max(600).nullish(),
  /** First occurrence, as the source states it. */
  firstDate: isoDate.nullish(),
  firstWeek: week.nullish(),
  /** Last occurrence or end of the series, as the source states it. */
  lastDate: isoDate.nullish(),
  lastWeek: week.nullish(),
  /** "There will be 8 weekly quizzes". */
  count: z.number().int().min(1).max(60).nullish(),
  /** "Quiz {n}" with the number of the first occurrence. */
  numbering: z.object({ template: z.string().min(3).max(80), start: z.number().int().min(0).max(100).default(1) }).nullish(),
  /** Weeks or dates with no occurrence ("no quiz in Week 5"). */
  except: z.array(z.object({ date: isoDate.nullish(), week: week.nullish(), reason: z.string().max(120).nullish() })).max(30).default([]),
  /** One occurrence moved or cancelled ("Quiz 3 moves to Monday, Oct 19"). */
  changes: z
    .array(z.object({ ordinal: z.number().int().min(1).max(60).nullish(), date: isoDate.nullish(), newDate: isoDate.nullish(), newTime: clock.nullish(), cancelled: z.boolean().default(false) }))
    .max(30)
    .default([]),
  /** What the source says happens on a holiday. "unknown" when it says nothing. */
  holidays: z.enum(["skip", "keep", "unknown"]).default("unknown"),
});
export type RecurrenceSpec = z.infer<typeof recurrenceSchema>;

export const scheduleSchema = z.discriminatedUnion("type", [
  /** One moment: a due date, or the start of a timed exam (with its end). */
  z.object({ type: z.literal("point"), due: pointSchema, end: pointSchema.nullish() }),
  /** An exam or submission window: open from `opens` until `closes`. Never collapsed into one date. */
  z.object({ type: z.literal("window"), opens: pointSchema, closes: pointSchema, durationMinutes: z.number().int().min(1).max(1440).nullish() }),
  /** "Due Friday of Week 3", "during Week 10". */
  z.object({ type: z.literal("week"), week, weekday: weekday.nullish(), time: clock.nullish(), timeBasis: z.enum(TIME_BASES).default("none"), boundary: z.enum(["start", "end"]).nullish() }),
  /** "During finals week". */
  z.object({ type: z.literal("finals") }),
  /** A repeating obligation. */
  z.object({ type: z.literal("recurring"), rule: recurrenceSchema }),
  /** Relative to another obligation in this result: "a week after each quiz". */
  z.object({ type: z.literal("relative"), to: z.string().min(1).max(40), offsetDays: z.number().int().min(-60).max(60), time: clock.nullish(), timeBasis: z.enum(TIME_BASES).default("none") }),
  /** The source names the obligation but no usable date. */
  z.object({ type: z.literal("unknown"), reason: z.string().min(1).max(200) }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

export const obligationSchema = z.object({
  /** Short id, unique in this result ("o1"). Used by relative schedules. */
  id: z.string().min(1).max(40),
  title: z.string().min(1).max(200),
  kind: z.enum(TASK_TYPES),
  number: z.string().max(20).nullish(),
  requirement: z.enum(REQUIREMENTS),
  /** What makes a conditional obligation apply ("if you choose the oral exam"). */
  condition: z.string().max(300).nullish(),
  lifecycle: z.enum(LIFECYCLES).default("scheduled"),
  schedule: scheduleSchema,
  release: pointSchema.nullish(),
  late: pointSchema.nullish(),
  /** explicit: the source writes the date; derived: it follows from a rule; unresolved: it doesn't. */
  status: z.enum(RESOLUTIONS),
  precision: z.enum(PRECISIONS),
  /** The source announces a change to an earlier deadline. */
  change: z.object({ kind: z.enum(CHANGE_KINDS), previous: pointSchema.nullish() }).nullish(),
  /** Grading weight or other note, never shown as AI output. */
  note: z.string().max(300).nullish(),
  evidence: z.array(evidenceSchema).min(1).max(6),
});
export type Obligation = z.infer<typeof obligationSchema>;

/** A recurring class meeting, so "at the start of discussion" can be resolved. */
export const meetingSchema = z.object({
  name: z.string().min(1).max(80),
  weekdays: z.array(weekday).min(1).max(7),
  start: clock,
  end: clock.nullish(),
  evidence: z.array(evidenceSchema).min(1).max(3),
});
export type Meeting = z.infer<typeof meetingSchema>;

/** A course-wide default ("Assignments are due on Mondays at 11:59 PM"). */
export const policySchema = z.object({
  /** The kind of item it covers, in the source's words ("participation assignments"). */
  appliesTo: z.string().min(1).max(80),
  weekday: weekday.nullish(),
  time: clock,
  evidence: z.array(evidenceSchema).min(1).max(3),
});
export type Policy = z.infer<typeof policySchema>;

export const extractionSchema = z.object({
  contractVersion: z.literal(CONTRACT_VERSION),
  obligations: z.array(obligationSchema).max(300),
  meetings: z.array(meetingSchema).max(20).default([]),
  policies: z.array(policySchema).max(20).default([]),
});
export type ExtractionResult = z.infer<typeof extractionSchema>;

/** JSON Schema of the contract, for providers that constrain output to a schema. */
export function extractionJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(extractionSchema, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>;
}
