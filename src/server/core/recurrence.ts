/**
 * Deterministic recurrence engine. Turns a recurrence rule (from the rule extractor or from a
 * validated semantic result) into dated occurrences. A model never does this arithmetic.
 *
 * - Local wall time: "Fridays at 4 PM" stays 4 PM across a daylight-saving change.
 * - Bounds come from the rule (first date or week, last date or week, count). When the source gives
 *   none, the term's instructional weeks bound the series and it is only partially resolved. With
 *   no term and no stated bound, nothing past the stated first occurrence is invented.
 * - A count with no first date can't say which weeks it covers, unless the term has exactly that
 *   many slots, so such a series stays unresolved.
 * - Holidays follow the source's policy. When it states none, an occurrence on a holiday is kept and
 *   flagged, so a person decides.
 * - Each occurrence has a stable key: its number in a numbered series ("Quiz 3" → n3), otherwise its
 *   original date. A moved occurrence keeps its key, so a change updates the same task instead of
 *   creating a new one.
 */
import { DateTime } from "luxon";
import type { TermInfo } from "./types";

export interface Holiday {
  date: string;
  name: string;
}

export interface RecurrenceContext {
  timezone: string;
  term?: TermInfo | null;
  /** Defaults to the term's holidays. */
  holidays?: Holiday[] | null;
  /** Hard cap on generated occurrences. */
  limit?: number;
}

export type OccurrenceState = "scheduled" | "holiday" | "cancelled";

export interface Occurrence {
  /** 1-based position among counted occurrences. */
  ordinal: number;
  /** Displayed number in a numbered series ("Quiz 3"), else null. */
  number: number | null;
  /** Stable identity within the series. */
  key: string;
  /** Local date (after any change). */
  date: string;
  /** Local date the rule gave before any change. */
  originalDate: string;
  /** Local wall time; 23:59 when the rule has no time. */
  at: DateTime;
  end: DateTime | null;
  hasTime: boolean;
  /** Academic week (needs the term's week 1). */
  week: number | null;
  state: OccurrenceState;
  /** explicit: the source states this occurrence; derived: it follows from the rule. */
  basis: "explicit" | "derived";
  notes: string[];
}

export type Resolution = "resolved" | "partial" | "unresolved";

export interface Expansion {
  occurrences: Occurrence[];
  resolution: Resolution;
  issues: string[];
  startFrom: "rule" | "term" | null;
  endFrom: "count" | "date" | "week" | "term" | null;
}

/** A recurrence rule, from the rule extractor or a validated semantic result (meeting times already resolved). */
export interface RecurrenceRule {
  frequency: "weekly" | "daily";
  /** Every N weeks / days. */
  interval?: number;
  /** 0 = Monday … 6 = Sunday. */
  weekdays?: number[];
  /** "HH:mm" local, or none. */
  time?: string | null;
  durationMinutes?: number | null;
  firstDate?: string | null;
  firstWeek?: number | null;
  lastDate?: string | null;
  lastWeek?: number | null;
  count?: number | null;
  numbering?: { template: string; start: number } | null;
  except?: Array<{ date?: string | null; week?: number | null; reason?: string | null }>;
  changes?: Array<{ ordinal?: number | null; date?: string | null; newDate?: string | null; newTime?: string | null; cancelled?: boolean }>;
  holidays?: "skip" | "keep" | "unknown";
}

const HARD_LIMIT = 60;

const weekdayOf = (d: DateTime) => d.weekday - 1; // 0 = Monday

function day(iso: string, zone: string): DateTime | null {
  const d = DateTime.fromISO(iso, { zone }).startOf("day");
  return d.isValid ? d : null;
}

function weekStart(week: number, term: TermInfo | null | undefined, zone: string): DateTime | null {
  if (!term?.week1Start) return null;
  const w1 = day(term.week1Start, zone);
  return w1 ? w1.plus({ weeks: week - 1 }) : null;
}

export function academicWeek(d: DateTime, term: TermInfo | null | undefined, zone: string): number | null {
  if (!term?.week1Start) return null;
  const w1 = day(term.week1Start, zone);
  if (!w1) return null;
  return Math.floor(d.setZone(zone).startOf("day").diff(w1, "days").days / 7) + 1;
}

/** Last day of instruction: the day before finals, else the term's last day. */
export function instructionEnd(term: TermInfo, zone: string): DateTime | null {
  if (term.finalsStart) return day(term.finalsStart, zone)?.minus({ days: 1 }) ?? null;
  return day(term.endDate, zone);
}

function parseClock(t: string | null | undefined): { hour: number; minute: number } | null {
  const m = t ? /^(\d{2}):(\d{2})$/.exec(t) : null;
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}

/** A local wall-clock moment. Reports times that don't exist on that day (spring-forward gap). */
function wallTime(d: DateTime, clock: { hour: number; minute: number } | null, zone: string): { at: DateTime; gap: boolean } {
  const want = clock ?? { hour: 23, minute: 59 };
  const at = DateTime.fromObject({ year: d.year, month: d.month, day: d.day, hour: want.hour, minute: want.minute }, { zone });
  return { at, gap: at.hour !== want.hour || at.minute !== want.minute };
}

/** Expand a rule into occurrences. Never throws on bad input: problems are reported in `issues`. */
export function expandRecurrence(rule: RecurrenceRule, ctx: RecurrenceContext): Expansion {
  const zone = ctx.timezone;
  const term = ctx.term ?? null;
  const holidays = new Map((ctx.holidays ?? term?.holidays ?? []).map((h) => [h.date, h.name]));
  const limit = Math.min(ctx.limit ?? HARD_LIMIT, HARD_LIMIT);
  const issues: string[] = [];
  const clock = parseClock(rule.time);
  const interval = Math.max(1, rule.interval ?? 1);
  const empty = (why: string): Expansion => ({ occurrences: [], resolution: "unresolved", issues: [...issues, why], startFrom: null, endFrom: null });

  // ── Start ──
  const firstDate = rule.firstDate ? day(rule.firstDate, zone) : null;
  if (rule.firstDate && !firstDate) return empty(`First date ${rule.firstDate} is not a valid date.`);
  let weekdays = [...new Set(rule.weekdays ?? [])].filter((w) => w >= 0 && w <= 6).sort();
  if (rule.frequency === "weekly" && weekdays.length === 0) {
    if (!firstDate) return empty("No weekday and no first date.");
    weekdays = [weekdayOf(firstDate)];
  }
  let start: DateTime | null = null;
  let startFrom: Expansion["startFrom"] = null;
  if (firstDate) {
    start = firstDate;
    startFrom = "rule";
    if (rule.frequency === "weekly" && !weekdays.includes(weekdayOf(firstDate))) issues.push(`The first date (${firstDate.toFormat("ccc LLL d")}) is not on the stated weekday.`);
  } else if (rule.firstWeek != null) {
    start = weekStart(rule.firstWeek, term, zone);
    if (!start) return empty(`The series starts in week ${rule.firstWeek}, but the term has no week 1 date.`);
    startFrom = "rule";
  } else if (term) {
    start = day(term.week1Start ?? term.startDate, zone);
    startFrom = "term";
  }
  if (!start) return empty("The series has no first date and no term to start from.");

  // ── End ──
  let end: DateTime | null = null;
  let endFrom: Expansion["endFrom"] = null;
  if (rule.lastDate) {
    end = day(rule.lastDate, zone)?.endOf("day") ?? null;
    if (!end) return empty(`Last date ${rule.lastDate} is not a valid date.`);
    endFrom = "date";
  } else if (rule.lastWeek != null) {
    end = weekStart(rule.lastWeek, term, zone)?.plus({ days: 6 }).endOf("day") ?? null;
    if (!end) return empty(`The series ends in week ${rule.lastWeek}, but the term has no week 1 date.`);
    endFrom = "week";
  }
  const count = rule.count ?? null;
  if (count != null && !end) endFrom = "count";
  const termEnd = term ? instructionEnd(term, zone)?.endOf("day") ?? null : null;
  if (count == null && !end) {
    if (termEnd) {
      end = termEnd;
      endFrom = "term";
    } else if (firstDate) {
      // Nothing bounds the series: keep only what the source states.
      end = firstDate.endOf("day");
      issues.push("The series has no end and no term to end with; only the stated first occurrence is kept.");
    } else return empty("The series has no end and no term to end with.");
  }
  if (end && end < start) return empty("The series ends before it starts.");

  // A count with no first date says how many, not which weeks.
  if (count != null && startFrom === "term") {
    const slots = expandSlots(start, termEnd ?? end, weekdays, rule, interval, limit).length;
    if (count < slots) return { occurrences: [], resolution: "unresolved", issues: [...issues, `${count} occurrences, but the source doesn't say which week the first one is in.`], startFrom, endFrom: "count" };
  }

  // ── Occurrences ──
  const except = rule.except ?? [];
  const excluded = (d: DateTime) => {
    const iso = d.toISODate()!;
    const wk = academicWeek(d, term, zone);
    return except.find((e) => (e.date && e.date === iso) || (e.week != null && wk === e.week));
  };
  const occurrences: Occurrence[] = [];
  const stopAt = end ?? termEnd ?? start.plus({ weeks: limit * interval });
  let ordinal = 0;
  for (const d of expandSlots(start, stopAt, weekdays, rule, interval, HARD_LIMIT * 3)) {
    if (count != null && ordinal >= count) break;
    if (occurrences.length >= limit) {
      issues.push(`Stopped after ${limit} occurrences.`);
      break;
    }
    const iso = d.toISODate()!;
    const ex = excluded(d);
    if (ex) continue;
    const holiday = holidays.get(iso);
    if (holiday && rule.holidays === "skip") continue;
    ordinal++;
    const number = rule.numbering ? rule.numbering.start + ordinal - 1 : null;
    const { at, gap } = wallTime(d, clock, zone);
    const notes: string[] = [];
    if (gap) notes.push(`${rule.time} doesn't exist on ${iso} (daylight saving); shown at ${at.toFormat("HH:mm")}.`);
    let state: OccurrenceState = "scheduled";
    if (holiday && rule.holidays !== "keep") {
      state = "holiday";
      notes.push(`Falls on ${holiday}; the source doesn't say what happens then.`);
    }
    occurrences.push({
      ordinal,
      number,
      key: number != null ? `n${number}` : iso,
      date: iso,
      originalDate: iso,
      at,
      end: clock && rule.durationMinutes ? at.plus({ minutes: rule.durationMinutes }) : null,
      hasTime: !!clock,
      week: academicWeek(d, term, zone),
      state,
      basis: firstDate && iso === firstDate.toISODate() ? "explicit" : "derived",
      notes,
    });
  }

  if (count != null && ordinal < count) {
    issues.push(`The source says ${count}, but only ${ordinal} fit ${endFrom === "date" || endFrom === "week" ? "before the stated end" : termEnd ? "in the term" : "the rule"}.`);
  }
  if (count != null && (endFrom === "date" || endFrom === "week") && ordinal === count && occurrences.length) {
    // Both a count and an end: they must agree on where the series stops.
    const more = expandSlots(occurrences[occurrences.length - 1].at.startOf("day").plus({ days: 1 }), end!, weekdays, rule, interval, 5).filter((d) => !excluded(d) && !(holidays.has(d.toISODate()!) && rule.holidays === "skip"));
    if (more.length) issues.push(`The source says ${count}, but the series continues until ${end!.toFormat("LLL d")}.`);
  }

  // ── Changes to single occurrences ──
  for (const ch of rule.changes ?? []) {
    const target = occurrences.find((o) => (ch.ordinal != null && o.ordinal === ch.ordinal) || (ch.date && o.originalDate === ch.date));
    if (!target) {
      issues.push(`A change refers to an occurrence (${ch.ordinal != null ? `#${ch.ordinal}` : ch.date}) that isn't in the series.`);
      continue;
    }
    target.basis = "explicit";
    if (ch.cancelled) {
      target.state = "cancelled";
      continue;
    }
    const moved = ch.newDate ? day(ch.newDate, zone) : target.at.startOf("day");
    if (!moved) {
      issues.push(`A change moves an occurrence to an invalid date (${ch.newDate}).`);
      continue;
    }
    const newClock = ch.newTime ? parseClock(ch.newTime) : clock;
    const { at, gap } = wallTime(moved, newClock, zone);
    if (gap) target.notes.push(`${ch.newTime ?? rule.time} doesn't exist on ${moved.toISODate()} (daylight saving).`);
    target.at = at;
    target.date = moved.toISODate()!;
    target.hasTime = !!newClock;
    target.end = newClock && rule.durationMinutes ? at.plus({ minutes: rule.durationMinutes }) : null;
    target.week = academicWeek(moved, term, zone);
    if (target.state === "holiday" && !holidays.has(target.date)) target.state = "scheduled";
  }

  const boundedByRule = startFrom === "rule" && (endFrom === "count" || endFrom === "date" || endFrom === "week");
  const flagged = occurrences.some((o) => o.state === "holiday");
  const resolution: Resolution = occurrences.length === 0 ? "unresolved" : boundedByRule && issues.length === 0 && !flagged ? "resolved" : "partial";
  return { occurrences, resolution, issues, startFrom, endFrom };
}

/** Candidate days of a rule from `start` to `end`, before exclusions and holidays. */
function expandSlots(start: DateTime, end: DateTime | null, weekdays: number[], rule: RecurrenceRule, interval: number, cap: number): DateTime[] {
  const out: DateTime[] = [];
  if (!end) return out;
  const firstMonday = start.minus({ days: weekdayOf(start) });
  for (let d = start; d <= end && out.length < cap; d = d.plus({ days: 1 })) {
    if (rule.frequency === "daily") {
      const offset = Math.round(d.diff(start, "days").days);
      if (offset % interval === 0 && (weekdays.length === 0 || weekdays.includes(weekdayOf(d)))) out.push(d);
      continue;
    }
    const weekOffset = Math.floor(Math.round(d.diff(firstMonday, "days").days) / 7);
    const isFirst = rule.firstDate && d.toISODate() === rule.firstDate;
    if (weekOffset % interval === 0 && (weekdays.includes(weekdayOf(d)) || isFirst)) out.push(d);
  }
  return out;
}
