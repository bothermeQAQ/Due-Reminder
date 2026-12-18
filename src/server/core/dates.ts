/**
 * Deterministic date understanding.
 *
 * chrono-node finds explicit/relative date expressions; everything that chrono gets wrong for
 * academic text (missing years, en-dash ranges, "Week 5", "Finals Week", "Every Sunday", "TBD",
 * "midnight") is handled here. All results are timezone-aware Luxon DateTimes.
 *
 * Rules (documented in docs/ARCHITECTURE.md):
 *  - Relative expressions are resolved against an explicit reference DateTime (email Date header,
 *    syllabus reference date chosen by the user) — never against "now" implicitly.
 *  - A missing year is inferred from the academic term window if known, otherwise the year that
 *    puts the date closest to the reference. Past dates are NOT pushed to next year.
 *  - A missing time yields an all-day item (stored at 23:59 local) flagged `time_assumed`.
 */
import * as chrono from "chrono-node";
import { DateTime } from "luxon";
import type { TermInfo } from "./types";

export interface DateContext {
  reference: DateTime;
  timezone: string;
  term?: TermInfo | null;
}

export interface FoundDate {
  /** Start instant (in ctx timezone). */
  at: DateTime;
  /** End instant for ranges ("Nov 20-22", "5:00-6:20pm"). */
  end?: DateTime;
  hasTime: boolean;
  hasEndTime: boolean;
  yearCertain: boolean;
  /** False for weekday-only/relative expressions ("Friday", "next Friday", "tomorrow"). */
  dayCertain: boolean;
  relative: boolean;
  ambiguous: boolean;
  text: string;
  index: number;
  warnings: string[];
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const WEEKDAY_RE = "(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?";

export function weekdayIndex(word: string): number | null {
  const w = word.toLowerCase().slice(0, 3);
  const i = WEEKDAYS.findIndex((d) => d.startsWith(w));
  return i >= 0 ? i : null; // 0 = Monday
}

/** Normalise punctuation chrono doesn't understand. */
export function normalizeDateText(text: string): string {
  return text
    .replace(/[–—−]/g, " - ") // en/em dash, minus → hyphen range
    .replace(/ /g, " ")
    .replace(/\b(\d{1,2}:\d{2})([ap])\b/gi, "$1$2m")
    .replace(/(\d)(st|nd|rd|th)\b/gi, "$1")
    .replace(/\b(\d{1,2})\.(\d{2})\s*(am|pm)\b/gi, "$1:$2 $3") // 11.59pm
    .replace(/\b(1[3-9]|2[0-3]):([0-5]\d)\s*(?:am|pm)\b/gi, "$1:$2") // "23:59 PM" (24-hour time with a stray PM)
    .replace(/\b(a\.m\.|p\.m\.)/gi, (m) => m.replace(/\./g, ""))
    .replace(/\s{2,}/g, " ");
}

export function parseIsoDate(d: string, zone: string): DateTime {
  return DateTime.fromISO(d, { zone });
}

/** Choose a year for a month/day without one. */
export function inferYear(month: number, day: number, ctx: DateContext): { year: number; warning?: string } {
  const refYear = ctx.reference.year;
  const candidates = [refYear - 1, refYear, refYear + 1];
  if (ctx.term) {
    const start = DateTime.fromISO(ctx.term.startDate, { zone: ctx.timezone }).minus({ days: 21 });
    const end = DateTime.fromISO(ctx.term.endDate, { zone: ctx.timezone }).plus({ days: 21 });
    const inside = candidates.filter((y) => {
      const d = DateTime.fromObject({ year: y, month, day }, { zone: ctx.timezone });
      return d.isValid && d >= start && d <= end;
    });
    if (inside.length === 1) return { year: inside[0] };
    const mid = start.plus({ milliseconds: end.diff(start).milliseconds / 2 });
    const best = closestYear(candidates, month, day, mid, ctx.timezone);
    return { year: best, warning: `Date ${month}/${day} falls outside the ${ctx.term.name} term; year assumed ${best}.` };
  }
  return { year: closestYear(candidates, month, day, ctx.reference, ctx.timezone) };
}

function closestYear(candidates: number[], month: number, day: number, target: DateTime, zone: string): number {
  let best = target.year;
  let bestDiff = Infinity;
  for (const y of candidates) {
    const d = DateTime.fromObject({ year: y, month, day }, { zone });
    if (!d.isValid) continue;
    const diff = Math.abs(d.diff(target, "days").days);
    if (diff < bestDiff - 0.001 || (Math.abs(diff - bestDiff) < 0.001 && y === target.year)) {
      best = y;
      bestDiff = diff;
    }
  }
  return best;
}

function componentsToDateTime(
  comp: chrono.ParsedComponents,
  ctx: DateContext,
  opts: { useImpliedDay: boolean; forcedYear?: number },
): DateTime {
  const year = opts.forcedYear ?? comp.get("year")!;
  const month = comp.get("month")!;
  const day = comp.get("day")!;
  const hour = comp.isCertain("hour") ? comp.get("hour")! : 23;
  const minute = comp.isCertain("hour") ? comp.get("minute") ?? 0 : 59;
  const tzOffset = comp.isCertain("timezoneOffset") ? comp.get("timezoneOffset") : null;
  if (tzOffset !== null && tzOffset !== undefined) {
    const sign = tzOffset >= 0 ? "+" : "-";
    const abs = Math.abs(tzOffset);
    const zone = `UTC${sign}${Math.floor(abs / 60)}${abs % 60 ? ":" + String(abs % 60).padStart(2, "0") : ""}`;
    return DateTime.fromObject({ year, month, day, hour, minute }, { zone }).setZone(ctx.timezone);
  }
  return DateTime.fromObject({ year, month, day, hour, minute }, { zone: ctx.timezone });
}

/** Find all date expressions in `text`. */
/** "Exam 02", "Lab 3", "HW #4": the number names the item. Masked (same length) before date parsing. */
const ITEM_NUMBER = /\b(exam|midterm|quiz|hw|homework|lab|project|assignment|worksheet|checkpoint|lecture|chapter|ch|part|pa|ps|pset|problem\s+set|discussion|milestone|module|unit|section|lesson|reading|paper|essay|test|review)\s*#?\s*(\d{1,2})(?!\d)(?!\s*(?::\d|am\b|pm\b|a\.m|p\.m|\/|-\d|–\d|th\b|st\b|nd\b|rd\b))/gi;

/**
 * A time the text states: "11:59", "5pm", "noon", "midnight", "at 5". chrono also reads a bare number
 * next to a date as an hour ("12 Monday, 11/9", where 12 is the week), which is not a stated time.
 */
const STATED_TIME = /\d:\d{2}|\d\s*(?:am|pm)\b|\b(?:noon|midnight)\b|(?:\bat|@)\s*\d/i;

export function maskItemNumbers(text: string): string {
  return text.replace(ITEM_NUMBER, (m) => m.replace(/\d/g, "#"));
}

export function findDates(rawText: string, ctx: DateContext): FoundDate[] {
  const text = maskItemNumbers(normalizeDateText(rawText));
  const refDate = ctx.reference.toJSDate();
  const results = chrono.parse(text, { instant: refDate, timezone: ctx.reference.offset }, { forwardDate: false });
  const out: FoundDate[] = [];
  for (const r of results) {
    const s = r.start;
    const hasWeekday = s.isCertain("weekday") || /\b(mon|tue|wed|thu|fri|sat|sun)/i.test(r.text);
    const dayCertain = s.isCertain("day");
    const monthCertain = s.isCertain("month");
    const isRelativeWord = /\b(today|tonight|tomorrow|yesterday|next|this|coming|last)\b/i.test(r.text);
    // A bare time right after a date ("10/6 by 11:59pm") belongs to that date.
    if (!dayCertain && !hasWeekday && !isRelativeWord) {
      const prev = out[out.length - 1];
      if (prev && !prev.hasTime && s.isCertain("hour") && STATED_TIME.test(r.text) && r.index - (prev.index + prev.text.length) <= 16) {
        prev.at = prev.at.set({ hour: s.get("hour")!, minute: s.get("minute") ?? 0 });
        prev.hasTime = true;
        prev.text = text.slice(prev.index, r.index + r.text.length).trim();
      }
      continue;
    }
    // Vague relative phrases ("the week before", "a few days later") don't name a day.
    if (!/\d|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|today|tonight|tomorrow|noon|midnight)/i.test(r.text)) continue;
    // "this week", "next month" are not days.
    if (/^(this|next|last|coming)\s+(week|month|year|quarter|semester|term)$/i.test(r.text.trim())) continue;
    // Drop matches that are only a month name ("may") or a bare number.
    if (/^\s*(may|march|june|august)\s*$/i.test(r.text)) continue;
    if (dayCertain && !monthCertain && !hasWeekday) continue; // e.g. "the 5th" alone
    const warnings: string[] = [];
    const relative = !dayCertain;
    let at: DateTime;
    let yearCertain = s.isCertain("year");
    if (relative) {
      at = componentsToDateTime(s, ctx, { useImpliedDay: true });
      // A bare weekday ("due Sunday") means the upcoming one, never one that already passed.
      if (!isRelativeWord && at < ctx.reference.startOf("day")) at = at.plus({ weeks: 1 });
    } else if (yearCertain) {
      at = componentsToDateTime(s, ctx, { useImpliedDay: false });
    } else {
      const inf = inferYear(s.get("month")!, s.get("day")!, ctx);
      if (inf.warning) warnings.push(inf.warning);
      at = componentsToDateTime(s, ctx, { useImpliedDay: false, forcedYear: inf.year });
      yearCertain = false;
    }
    if (!at.isValid) continue;
    let hasTime = s.isCertain("hour") && STATED_TIME.test(r.text);
    if (s.isCertain("hour") && !hasTime) at = at.set({ hour: 23, minute: 59 });
    // "midnight": chrono keeps the named day at 00:00; students read "Friday at midnight" as
    // the end of Friday, so use 11:59 PM of the named day.
    if (/\bmidnight\b/i.test(r.text)) {
      at = at.set({ hour: 23, minute: 59 });
      hasTime = true;
      warnings.push("“midnight” interpreted as 11:59 PM of that day.");
    }
    let end: DateTime | undefined;
    let hasEndTime = false;
    if (r.end) {
      const e = r.end;
      const endYear = e.isCertain("year") ? e.get("year")! : at.year;
      const endMonth = e.get("month") ?? at.month;
      const endDay = e.get("day") ?? at.day;
      hasEndTime = e.isCertain("hour") && STATED_TIME.test(r.text);
      const candidate = DateTime.fromObject(
        {
          year: endYear,
          month: endMonth,
          day: endDay,
          hour: hasEndTime ? e.get("hour")! : 23,
          minute: hasEndTime ? e.get("minute") ?? 0 : 59,
        },
        { zone: ctx.timezone },
      );
      if (candidate.isValid && candidate >= at) end = candidate;
      else if (candidate.isValid) end = candidate.plus({ years: 1 }); // "Dec 30 - Jan 2"
    }
    const ambiguous = /\bnext\s+(mon|tue|wed|thu|fri|sat|sun)/i.test(r.text);
    if (ambiguous) warnings.push(`“${r.text.trim()}” is ambiguous; interpreted as ${at.toFormat("cccc LLL d")} (the weekday in the following week).`);
    out.push({
      at,
      end,
      hasTime,
      hasEndTime,
      yearCertain,
      dayCertain,
      relative,
      ambiguous,
      text: r.text.trim(),
      index: r.index,
      warnings,
    });
  }
  return out;
}

// ───────────────────────── Academic weeks / finals / recurrence ─────────────────────────

export interface WeekRef {
  week: number;
  weekday: number | null; // 0=Mon
  text: string;
  index: number;
}

/** "Week 5", "Wk 5 Friday", "Friday of week 5", "W5". */
export function findWeekRefs(text: string): WeekRef[] {
  const refs: WeekRef[] = [];
  const re = new RegExp(
    `(?:\\b${WEEKDAY_RE}\\b[,\\s]*(?:of|in)?\\s*)?\\b(?:week|wk)\\.?\\s*#?(\\d{1,2})\\b(?:[,\\s]*\\(?\\b${WEEKDAY_RE}\\b\\)?)?`,
    "gi",
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const wd = m[1] ?? m[3];
    refs.push({ week: Number(m[2]), weekday: wd ? weekdayIndex(wd) : null, text: m[0].trim(), index: m.index });
  }
  return refs;
}

export function weekWindow(week: number, ctx: DateContext): { start: DateTime; end: DateTime } | null {
  if (!ctx.term?.week1Start) return null;
  const w1 = DateTime.fromISO(ctx.term.week1Start, { zone: ctx.timezone }).startOf("day");
  const start = w1.plus({ weeks: week - 1 });
  return { start, end: start.plus({ days: 6 }).set({ hour: 23, minute: 59 }) };
}

export function weekdayInWeek(week: number, weekday: number, ctx: DateContext): DateTime | null {
  const w = weekWindow(week, ctx);
  if (!w) return null;
  return w.start.plus({ days: weekday }).set({ hour: 23, minute: 59 });
}

export function mentionsFinalsWeek(text: string): boolean {
  return /\b(during|in)\s+(the\s+)?finals?\s*(week|period)\b|\bfinals?\s+week\b|\bfinal\s+exam\s+(week|period)\b|\bexam\s+week\b/i.test(text);
}

export function finalsWindow(ctx: DateContext): { start: DateTime; end: DateTime } | null {
  if (!ctx.term?.finalsStart || !ctx.term?.finalsEnd) return null;
  return {
    start: DateTime.fromISO(ctx.term.finalsStart, { zone: ctx.timezone }).startOf("day"),
    end: DateTime.fromISO(ctx.term.finalsEnd, { zone: ctx.timezone }).set({ hour: 23, minute: 59 }),
  };
}

/** A room or a release date can be pending even when the deadline is known. */
export function pendingDeadline(text: string): "date" | "time" | null {
  let pending: "time" | null = null;
  for (const marker of text.matchAll(/\b(?:TBD|TBA|to be (?:determined|announced|decided)|will be announced|not (?:yet )?(?:set|announced))\b/gi)) {
    const label = text.slice(Math.max(0, marker.index - 55), marker.index).replace(/(?:\bis)?[\s:–—-]*$/i, "").trim();
    // "Moved from TBD to Oct 19" has acquired a date.
    if (/\b(?:from|previously|originally|was)$/i.test(label) && /\b(?:to|now|due)\b/i.test(text.slice(marker.index + marker[0].length))) continue;
    if (/^not /i.test(marker[0]) && !/\b(?:due|deadline|date|time)$/i.test(label)) continue;
    if (/\btime (?:and|&) (?:location|room|venue)$/i.test(label)) {
      pending = "time";
      continue;
    }
    if (/\b(?:room|location|venue|classroom|link|details?|grades?|(?:late|release|opening|assigned)(?: (?:due|submission))?(?: date| time| deadline)?)$/i.test(label)) continue;
    if (/\btime(?: due)?$/i.test(label) && !/\bdate (?:and|&) time$/i.test(label)) pending = "time";
    else return "date";
  }
  return pending;
}

export interface Recurrence {
  weekday: number;
  hour: number;
  minute: number;
  hasTime: boolean;
  text: string;
}

/** "every Sunday", "Sundays at 11:59pm", "weekly on Tuesday", "always due on Tuesday at 11:59 pm". */
export function findRecurrence(rawText: string): Recurrence | null {
  const text = normalizeDateText(rawText);
  const patterns = [
    new RegExp(`\\bevery\\s+${WEEKDAY_RE}\\b`, "i"),
    new RegExp(`\\bweekly\\b[^.;]{0,40}?\\b(?:on\\s+)?${WEEKDAY_RE}s?\\b`, "i"),
    new RegExp(`\\balways\\b[^.;]{0,40}?\\bon\\s+${WEEKDAY_RE}s?\\b`, "i"),
    new RegExp(`\\b(?:on\\s+|by\\s+|due\\s+)${WEEKDAY_RE}s\\b`, "i"), // "due Sundays"
    new RegExp(`\\beach\\s+${WEEKDAY_RE}\\b`, "i"),
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (!m) continue;
    const wdWord = m.slice(1).find((g) => g && weekdayIndex(g) !== null);
    if (!wdWord) continue;
    const weekday = weekdayIndex(wdWord)!;
    const after = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 40);
    const tm = after.match(/^\s*[,(@]?\s*(?:(?:at|by)\s*)?(?:(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)|(noon|midnight)|([01]?\d|2[0-3]):([0-5]\d))\b/i);
    let hour = 23;
    let minute = 59;
    let hasTime = false;
    if (tm) {
      hasTime = true;
      if (tm[5]) {
        hour = Number(tm[5]);
        minute = Number(tm[6]);
      } else if (tm[4]) {
        if (tm[4].toLowerCase() === "noon") {
          hour = 12;
          minute = 0;
        }
      } else {
        hour = Number(tm[1]) % 12 + (tm[3].toLowerCase() === "pm" ? 12 : 0);
        minute = tm[2] ? Number(tm[2]) : 0;
      }
    }
    return { weekday, hour, minute, hasTime, text: m[0] };
  }
  return null;
}

export function endOfDayLocal(d: DateTime): DateTime {
  return d.set({ hour: 23, minute: 59, second: 0, millisecond: 0 });
}

export function toIso(d: DateTime | null | undefined): string | null {
  if (!d || !d.isValid) return null;
  return d.toUTC().toISO({ suppressMilliseconds: true });
}
