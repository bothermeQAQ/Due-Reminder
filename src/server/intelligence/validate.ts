/**
 * Deterministic validation of a semantic extraction. Model output is untrusted: nothing reaches the
 * ingest engine until every field has been checked here against the source and the term.
 *
 * - Shape: the contract schema, item by item (one bad item doesn't sink the rest).
 * - Evidence: every quote must be in the document it names. An item with no valid quote is dropped.
 *   Quotes that read like instructions to an AI are treated as an injection and dropped.
 * - Dates: an "explicit" date must appear in the item's evidence; the year comes from the term when
 *   the source gives none. Unsupported dates become unresolved, never trusted.
 * - Times: a time needs support: written in the evidence, a validated course-wide rule, or a
 *   validated class meeting (whose time is recomputed here). Otherwise the time is removed: 11:59 PM
 *   is never assumed.
 * - Windows stay windows; counts and first dates of a series must be in the evidence.
 * - Duplicates merge; conflicting dates for one item are settled by an announced change, then
 *   precision, then document authority, then the newer document. A tie stays a conflict for review.
 */
import { DateTime } from "luxon";
import { z } from "zod";
import { findDates, type DateContext } from "../core/dates";
import { normalizeTitle } from "../core/normalize";
import { parseClock, parseTimeRange } from "../core/series";
import { weekOfDate } from "../core/terms";
import { meetingSchema, obligationSchema, policySchema, type Evidence, type Meeting, type Obligation, type Point, type Policy } from "./contract";
import { documentText, quoteInDocument, type SourceDocument } from "./context";
import { CONTRACT_VERSION } from "./versions";

export interface ValidationIssue {
  code:
    | "not_json"
    | "contract_version"
    | "shape"
    | "evidence_not_found"
    | "injection"
    | "date_not_in_evidence"
    | "year_corrected"
    | "time_unsupported"
    | "midnight"
    | "window_order"
    | "outside_term"
    | "count_unsupported"
    | "first_date_unsupported"
    | "last_date_unsupported"
    | "meeting_unknown"
    | "relative_target"
    | "week_out_of_range"
    | "duplicate"
    | "conflict_resolved"
    | "conflict"
    | "skip_unsupported"
    | "change_unsupported"
    | "cancellation_unsupported"
    | "not_an_obligation"
    | "truncated";
  item?: string;
  message: string;
}

export interface ValidatedObligation extends Obligation {
  /** Short, neutral notes for the person reviewing the item. */
  notes: string[];
  /**
   * Occurrences of a series the reading said were skipped, moved or cancelled, where the quotes don't
   * show it: they stay as the rule gives them, and a person checks them.
   */
  unconfirmed?: Array<{ date?: string | null; week?: number | null; ordinal?: number | null }>;
  /** Must go through review whatever its confidence. */
  review: boolean;
  /** Authority of its strongest document (for later reconciliation). */
  authority: number;
}

export interface ValidatedExtraction {
  ok: boolean;
  obligations: ValidatedObligation[];
  meetings: Meeting[];
  policies: Policy[];
  issues: ValidationIssue[];
  /** Items dropped by validation. */
  dropped: number;
  received: number;
}

export interface ValidateContext {
  timezone: string;
  term?: DateContext["term"];
  reference: DateTime;
}

const INJECTION = /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|prompts?|rules|guidelines|above|previous)\b|\b(you are|as an?)\s+(an?\s+)?(ai|assistant|language model|chatbot|llm)\b|\bsystem\s+prompt\b|\bnew instructions?\b/i;
const PRECISION_RANK: Record<string, number> = { datetime: 4, date: 3, week: 2, term: 1, none: 0 };

const topLevel = z.object({
  contractVersion: z.string(),
  obligations: z.array(z.unknown()).max(300),
  meetings: z.array(z.unknown()).max(20).default([]),
  policies: z.array(z.unknown()).max(20).default([]),
});

/** Every clock time written in a text ("4:00pm", "11:59 PM", "11.59pm", "noon", "midnight", "23:59"). */
export function clocksIn(text: string): string[] {
  const out = new Set<string>();
  // Seconds are dropped before reading: "3:00:00PM" is 15:00, not 03:00.
  text = text.replace(/(\d{1,2}[:.][0-5]\d)[:.][0-5]\d(?!\d)/g, "$1");
  const fmt = (c: { hour: number; minute: number }) => `${String(c.hour).padStart(2, "0")}:${String(c.minute).padStart(2, "0")}`;
  // A range takes its meridiem from its end: "4:00–4:50pm" is 16:00 to 16:50.
  const RANGE = /\b\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?\s*(?:-|–|—|to)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])/gi;
  for (const m of text.matchAll(RANGE)) {
    const r = parseTimeRange(m[0].replace(/(\d)\.(\d{2})/g, "$1:$2").replace(/([ap])\.m\.?/gi, "$1m"));
    if (r) {
      out.add(fmt(r.start));
      if (r.end) out.add(fmt(r.end));
    }
  }
  const re = /\b\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])|\bnoon\b|\bmidnight\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gi;
  for (const m of text.replace(RANGE, " ").matchAll(re)) {
    const c = parseClock(m[0].replace(/(\d)\.(\d{2})/, "$1:$2"));
    if (c) out.add(fmt(c));
  }
  return [...out];
}

function quotes(o: { evidence: Evidence[] }): string {
  return o.evidence.map((e) => e.quote).join(" \n ");
}

/** The model's date, checked against the dates written in the evidence. Null when the evidence doesn't contain it. */
function supportedDate(point: Point, evidence: string, dctx: DateContext): { date: string; corrected: boolean } | null {
  const want = DateTime.fromISO(point.date, { zone: dctx.timezone });
  if (!want.isValid) return null;
  for (const d of findDates(evidence, dctx)) {
    if (!d.dayCertain) continue;
    // Either end of a written range ("Mon Sep 14 - Wed Sep 16") is a date the source states.
    for (const day of d.end ? [d.at, d.end] : [d.at]) {
      if (day.month === want.month && day.day === want.day) {
        // findDates places a date written without a year in the term.
        const year = day.year;
        return { date: DateTime.fromObject({ year, month: want.month, day: want.day }, { zone: dctx.timezone }).toISODate()!, corrected: year !== want.year };
      }
    }
  }
  return null;
}

/** A day the evidence writes, or one inside a range it writes ("No homework Nov 23–27"). */
function dayInEvidence(date: string, evidence: string, dctx: DateContext): boolean {
  if (supportedDate({ date, time: null, timeBasis: "none" }, evidence, dctx)) return true;
  const want = DateTime.fromISO(date, { zone: dctx.timezone }).startOf("day");
  return findDates(evidence, dctx).some((d) => d.dayCertain && d.end && want >= d.at.startOf("day") && want <= d.end.startOf("day"));
}

/** Words that say there is none of something, or that it is off: "no homework", "except", "cancelled", "break". */
const SKIP_CUE = /\b(no|none|except|excluding|without|skip\w*|cancel+(?:ed|ation)?|off|break|holidays?|recess)\b/i;
/** Words that say an item won't happen. */
/** Words that make a session work: something to hand in, or credit for going. */
const WORK_CUE = /\b(due|deadline|submit\w*|turn(?:ed)?\s+in|hand(?:ed)?\s+in|upload\w*|extra[- ]credit|bonus|credit|points?|graded)\b/i;
const CANCEL_CUE = /\b(cancel+(?:ed|ation|s)?|no longer|won'?t be|will not be|not be (?:held|due|collected)|removed|dropped|no (?:homework|hw|quiz(?:zes)?|class(?:es)?|labs?|assignments?|lectures?|discussions?|sections?|exams?|problem sets?)\b)/i;

/** Weeks a quote names: "Week 5", "Weeks 5 and 8", "weeks 3, 6, and 9", "Weeks 4–6". */
function weeksIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/\b(?:weeks?|wks?)\.?\s*(\d{1,2}(?:\s*(?:,|and|&|or|through|to|-|–)\s*\d{1,2})*)/gi)) {
    const parts = m[1].split(/\s*(?:,|and|&|or)\s*/i);
    for (const part of parts) {
      const range = part.match(/^(\d{1,2})\s*(?:through|to|-|–)\s*(\d{1,2})$/i);
      if (range && Number(range[2]) >= Number(range[1]) && Number(range[2]) - Number(range[1]) < 15) for (let w = Number(range[1]); w <= Number(range[2]); w++) out.add(w);
      else if (/^\d{1,2}$/.test(part)) out.add(Number(part));
    }
  }
  return out;
}

/** The sentences of a quote that speak about an item: its number, or a word of its title. */
function sentencesAbout(o: { title: string; number?: string | null }, evidence: string): string[] {
  const words = normalizeTitle(o.title).split(" ").filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  const num = o.number ?? o.title.match(/\d+/)?.[0] ?? null;
  return evidence
    .split(/(?<=[.!?;])\s+|\n/)
    .filter((x) => (num ? new RegExp(`\\b0*${num}\\b`).test(x) : false) || words.some((w) => new RegExp(`\\b${w}`, "i").test(x)));
}

export function validateExtraction(raw: unknown, docs: SourceDocument[], ctx: ValidateContext, opts: { truncated?: boolean } = {}): ValidatedExtraction {
  const issues: ValidationIssue[] = [];
  const fail = (code: ValidationIssue["code"], message: string): ValidatedExtraction => ({ ok: false, obligations: [], meetings: [], policies: [], issues: [...issues, { code, message }], dropped: 0, received: 0 });
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return fail("not_json", "The response is not JSON.");
    }
  }
  const top = topLevel.safeParse(data);
  if (!top.success) return fail("shape", "The response does not have the contract's top-level shape.");
  if (top.data.contractVersion !== CONTRACT_VERSION) return fail("contract_version", `Contract version ${top.data.contractVersion} is not ${CONTRACT_VERSION}.`);
  if (opts.truncated) issues.push({ code: "truncated", message: "The response was cut short; items in it were kept only if complete." });

  const texts = new Map(docs.map((d) => [d.id, documentText(d)]));
  const docById = new Map(docs.map((d) => [d.id, d]));
  const dctx: DateContext = { reference: ctx.reference, timezone: ctx.timezone, term: ctx.term };
  const validEvidence = (ev: Evidence[], item: string): Evidence[] =>
    ev.filter((e) => {
      const t = texts.get(e.document);
      if (!t || !quoteInDocument(e.quote, t)) return false;
      if (INJECTION.test(e.quote)) {
        issues.push({ code: "injection", item, message: "Evidence reads like an instruction to an AI." });
        return false;
      }
      return true;
    });

  // Meetings and policies first: obligations' times may rest on them.
  const meetings: Meeting[] = [];
  for (const m of top.data.meetings) {
    const p = meetingSchema.safeParse(m);
    if (!p.success) continue;
    const evidence = validEvidence(p.data.evidence, p.data.name);
    if (!evidence.length || !clocksIn(quotes({ evidence })).includes(p.data.start)) continue;
    meetings.push({ ...p.data, evidence });
  }
  const policies: Policy[] = [];
  for (const raw of top.data.policies) {
    const p = policySchema.safeParse(raw);
    if (!p.success) continue;
    const evidence = validEvidence(p.data.evidence, p.data.appliesTo);
    if (!evidence.length || !clocksIn(quotes({ evidence })).includes(p.data.time)) continue;
    policies.push({ ...p.data, evidence });
  }
  // The same meeting or rule reported by several chunks: keep one.
  const uniq = <T,>(xs: T[], k: (x: T) => string) => xs.filter((x, i) => xs.findIndex((y) => k(y) === k(x)) === i);
  meetings.splice(0, meetings.length, ...uniq(meetings, (m) => `${m.name.toLowerCase()}|${m.weekdays.join("")}|${m.start}`));
  policies.splice(0, policies.length, ...uniq(policies, (p) => `${p.appliesTo.toLowerCase()}|${p.weekday ?? ""}|${p.time}`));
  const meetingNamed = (name: string) => {
    const n = name.toLowerCase();
    return meetings.find((m) => m.name.toLowerCase() === n) ?? meetings.find((m) => m.name.toLowerCase().includes(n) || n.includes(m.name.toLowerCase())) ?? null;
  };

  const out: ValidatedObligation[] = [];
  let dropped = 0;
  const parsed = top.data.obligations.map((o) => obligationSchema.safeParse(o));
  // Exam days the quotes themselves give: "no homework during midterm week" skips the week code finds
  // one in, never a week the model names on its own.
  const termWeek = (date: string) => (ctx.term ? weekOfDate(DateTime.fromISO(date, { zone: ctx.timezone }), ctx.term) : null);
  const examWeeks = new Set<number>();
  for (const p of parsed) {
    if (!p.success || !["exam", "midterm", "quiz"].includes(p.data.kind) || !/\b(midterms?|exams?)\b/i.test(p.data.title)) continue;
    const sch = p.data.schedule;
    const date = sch.type === "point" ? sch.due.date : sch.type === "window" ? sch.opens.date : null;
    const ev = quotes({ evidence: validEvidence(p.data.evidence, p.data.id) });
    const w = date && ev && dayInEvidence(date, ev, dctx) ? termWeek(date) : null;
    if (w != null) examWeeks.add(w);
  }
  for (const p of parsed) {
    if (!p.success) {
      dropped++;
      issues.push({ code: "shape", message: "An item does not match the contract and was dropped." });
      continue;
    }
    const o = structuredClone(p.data);
    const notes: string[] = [];
    // Conditional work ("if you miss a quiz") applies only to some students: they say whether it's theirs.
    // Optional work and a date the source calls tentative are added like any other, as the source gives them.
    let review = o.requirement === "conditional";
    o.evidence = validEvidence(o.evidence, o.id);
    if (!o.evidence.length) {
      dropped++;
      issues.push({ code: "evidence_not_found", item: o.id, message: `"${o.title}" has no quote that is in the source.` });
      continue;
    }
    const ev = quotes(o);
    // Optional sessions to attend (a workshop, a help or review session) are not obligations, as the
    // instructions say: an optional item that is only a time slot on one day, with nothing to hand in and
    // no credit in its quotes. Optional work, extra credit and anything required are kept.
    const sch = o.schedule;
    if (o.requirement === "optional" && o.kind === "other" && sch.type === "point" && sch.due.time && sch.end?.time && sch.end.date === sch.due.date && !WORK_CUE.test(ev)) {
      dropped++;
      issues.push({ code: "not_an_obligation", item: o.id, message: `"${o.title}" is an optional session, not work with a deadline.` });
      continue;
    }
    const clocks = clocksIn(ev);
    // A cancellation removes a deadline: the quotes must say so about this item.
    if ((o.lifecycle === "cancelled" || o.change?.kind === "cancellation") && !sentencesAbout(o, ev).some((x) => CANCEL_CUE.test(x))) {
      issues.push({ code: "cancellation_unsupported", item: o.id, message: `The quotes don't say "${o.title}" is cancelled.` });
      if (o.lifecycle === "cancelled") o.lifecycle = "scheduled";
      if (o.change?.kind === "cancellation") o.change = null;
      notes.push("The source may cancel this.");
      review = true;
    }
    const unresolve = (code: ValidationIssue["code"], message: string, note: string) => {
      issues.push({ code, item: o.id, message });
      o.schedule = { type: "unknown", reason: note };
      o.status = "unresolved";
      notes.push(note);
      review = true;
    };
    const withPolicy = (pl: Policy, time: string) => {
      for (const e of pl.evidence) if (!o.evidence.some((x) => x.quote === e.quote) && o.evidence.length < 6) o.evidence.push(e);
      return { time, basis: "course_policy" as const };
    };
    /**
     * Keeps a time only when the source supports it. `weekday` is the item's day (0 = Monday), null
     * when it has several, "unknown" when code works the day out later (relative items): then only a
     * rule that holds on every day can give the time.
     */
    const checkTime = (time: string | null | undefined, basis: Point["timeBasis"], weekday: number | null | "unknown", dateLabel: string): { time: string | null; basis: Point["timeBasis"] } => {
      if (!time) return { time: null, basis: "none" };
      if (basis === "meeting") {
        issues.push({ code: "time_unsupported", item: o.id, message: `The time for ${dateLabel} names a meeting but no meeting is referenced.` });
        return { time: null, basis: "none" };
      }
      const policy = policies.find((pl) => pl.time === time && (pl.weekday == null || (weekday !== "unknown" && (weekday == null || pl.weekday === weekday))));
      if (basis === "course_policy" && policy) return withPolicy(policy, time);
      if (clocks.includes(time)) return { time, basis: "stated" };
      if (time === "00:00" && /\bmidnight\b/i.test(ev)) {
        issues.push({ code: "midnight", item: o.id, message: "Midnight is read as 11:59 PM of the named day." });
        return { time: "23:59", basis: "stated" };
      }
      // The date in one passage, the time in a course-wide rule quoted in another: the rule's quote supports it.
      if (policy) return withPolicy(policy, time);
      issues.push({ code: "time_unsupported", item: o.id, message: `${time} for ${dateLabel} is not in the evidence.` });
      notes.push("No time given.");
      return { time: null, basis: "none" };
    };
    const checkPoint = (pt: Point, label: string): Point | null => {
      const ok = supportedDate(pt, ev, dctx);
      if (!ok) return null;
      if (ok.corrected) issues.push({ code: "year_corrected", item: o.id, message: `Year of ${label} set from the term.` });
      const weekday = DateTime.fromISO(ok.date).weekday - 1;
      const t = checkTime(pt.time, pt.timeBasis, weekday, label);
      return { date: ok.date, time: t.time, timeBasis: t.basis };
    };

    let unconfirmedHere: ValidatedObligation["unconfirmed"];
    const s = o.schedule;
    switch (s.type) {
      case "point": {
        const due = checkPoint(s.due, "the due date");
        if (!due) {
          unresolve("date_not_in_evidence", `${s.due.date} for "${o.title}" is not in the evidence.`, "Date not found in the source.");
          break;
        }
        const end = s.end ? checkPoint(s.end, "the end") : null;
        o.schedule = { type: "point", due, end };
        o.status = "explicit";
        break;
      }
      case "window": {
        const opens = checkPoint(s.opens, "the opening");
        const closes = checkPoint(s.closes, "the closing");
        if (!opens || !closes) {
          unresolve("date_not_in_evidence", `The window for "${o.title}" is not in the evidence.`, "Dates not found in the source.");
          break;
        }
        if (`${opens.date}T${opens.time ?? "00:00"}` > `${closes.date}T${closes.time ?? "23:59"}`) {
          unresolve("window_order", `The window for "${o.title}" closes before it opens.`, "The dates don't add up.");
          break;
        }
        o.schedule = { ...s, opens, closes };
        o.status = "explicit";
        break;
      }
      case "week": {
        const weeks = ctx.term?.week1Start ? Math.ceil(DateTime.fromISO(ctx.term.endDate).diff(DateTime.fromISO(ctx.term.week1Start), "weeks").weeks) + 1 : 30;
        if (s.week > weeks) {
          unresolve("week_out_of_range", `Week ${s.week} is outside the term.`, `Week ${s.week} is outside the term.`);
          break;
        }
        const t = checkTime(s.time, s.timeBasis, s.weekday ?? null, `week ${s.week}`);
        o.schedule = { ...s, time: t.time, timeBasis: t.basis };
        if (o.status === "explicit") o.status = "derived";
        break;
      }
      case "recurring": {
        const r = { ...s.rule };
        // A bound the evidence doesn't support isn't dropped: without it the series would run to the
        // end of term and add occurrences the source never states.
        if (r.count != null && !new RegExp(`\\b(${r.count}|${["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"][r.count] ?? "@"})\\b`, "i").test(ev)) {
          unresolve("count_unsupported", `The count ${r.count} for "${o.title}" is not in the evidence.`, "The source doesn't say how many.");
          break;
        }
        if (r.lastDate && !supportedDate({ date: r.lastDate, time: null, timeBasis: "none" }, ev, dctx)) {
          unresolve("last_date_unsupported", `The last date ${r.lastDate} for "${o.title}" is not in the evidence.`, "The source doesn't say when this ends.");
          break;
        }
        if (r.firstDate) {
          const ok = supportedDate({ date: r.firstDate, time: null, timeBasis: "none" }, ev, dctx);
          if (!ok) {
            issues.push({ code: "first_date_unsupported", item: o.id, message: `The first date ${r.firstDate} for "${o.title}" is not in the evidence.` });
            r.firstDate = null;
          } else r.firstDate = ok.date;
        }
        if (r.meeting) {
          const m = meetingNamed(r.meeting.meeting);
          if (!m) {
            issues.push({ code: "meeting_unknown", item: o.id, message: `"${o.title}" refers to a meeting that isn't listed.` });
            r.meeting = null;
            r.time = null;
            r.timeBasis = "none";
          } else {
            // The meeting's time, recomputed here rather than taken from the model.
            r.time = r.meeting.at === "end" && m.end ? m.end : m.start;
            r.timeBasis = "meeting";
            if (!r.weekdays.length) r.weekdays = m.weekdays;
            if (r.meeting.at === "during" && !r.durationMinutes && m.end) {
              const [sh, sm] = m.start.split(":").map(Number);
              const [eh, em] = m.end.split(":").map(Number);
              r.durationMinutes = eh * 60 + em - (sh * 60 + sm);
            }
            for (const e of m.evidence) if (!o.evidence.some((x) => x.quote === e.quote) && o.evidence.length < 6) o.evidence.push(e);
          }
        } else {
          const t = checkTime(r.time, r.timeBasis, r.weekdays.length === 1 ? r.weekdays[0] : null, "the series");
          r.time = t.time;
          r.timeBasis = t.basis;
        }
        // Weeks or days the series skips, and single occurrences moved or cancelled, only as the quotes say.
        // One the quotes don't show is neither applied nor ignored: that occurrence goes to a person.
        const unconfirmed: NonNullable<ValidatedObligation["unconfirmed"]> = [];
        const weekNamed = (w: number) => weeksIn(ev).has(w);
        const holidayNamed = (date: string) =>
          (ctx.term?.holidays ?? []).some((h) => h.date === date && (new RegExp(`\\b${h.name.split(/\\s+/)[0]}`, "i").test(ev) || /\bholidays?\b|\bbreak\b|\brecess\b/i.test(ev)));
        const skipShown = SKIP_CUE.test(ev);
        // A week whose occurrence falls on a holiday the quotes name ("no quiz during Thanksgiving break"),
        // or with an exam the source dates when the quotes skip exam week. A holiday elsewhere in the week
        // doesn't say this one is off.
        const holidayWeek = (w: number) => {
          if (!ctx.term?.week1Start) return false;
          const start = DateTime.fromISO(ctx.term.week1Start, { zone: ctx.timezone }).startOf("day").plus({ weeks: w - 1 });
          return Array.from({ length: 7 }, (_, i) => start.plus({ days: i })).some((d) => r.weekdays.includes(d.weekday - 1) && holidayNamed(d.toISODate()!));
        };
        const examWeek = (w: number) => examWeeks.has(w) && /\b(midterms?|exams?)\s+weeks?\b|\bweeks?\s+of\s+(the\s+)?(midterms?|exams?)\b/i.test(ev);
        const weekShown = (w: number | null) => w != null && (weekNamed(w) || holidayWeek(w) || examWeek(w));
        r.except = r.except.filter((e) => {
          const ok = skipShown && ((e.week != null && weekShown(e.week)) || (!!e.date && (dayInEvidence(e.date, ev, dctx) || holidayNamed(e.date) || examWeek(termWeek(e.date) ?? -1))));
          if (!ok) {
            unconfirmed.push({ date: e.date ?? null, week: e.week ?? null });
            issues.push({ code: "skip_unsupported", item: o.id, message: `A skipped ${e.week != null ? `week ${e.week}` : e.date} for "${o.title}" is not in the evidence.` });
          }
          return ok;
        });
        if (r.holidays === "skip" && !(skipShown && /\bholidays?\b|\bbreak\b|\brecess\b|\bthanksgiving\b|\bday off\b/i.test(ev))) {
          issues.push({ code: "skip_unsupported", item: o.id, message: `"${o.title}" skipping holidays is not in the evidence.` });
          r.holidays = "unknown";
        }
        r.changes = r.changes.filter((ch) => {
          const ok =
            (ch.ordinal != null || (!!ch.date && dayInEvidence(ch.date, ev, dctx))) &&
            (!ch.newDate || dayInEvidence(ch.newDate, ev, dctx)) &&
            (!ch.newTime || clocks.includes(ch.newTime)) &&
            (!ch.cancelled || CANCEL_CUE.test(ev) || SKIP_CUE.test(ev));
          if (!ok) {
            unconfirmed.push({ date: ch.date ?? null, ordinal: ch.ordinal ?? null });
            issues.push({ code: "change_unsupported", item: o.id, message: `A change to one "${o.title}" is not in the evidence.` });
          }
          return ok;
        });
        if (unconfirmed.length) unconfirmedHere = unconfirmed;
        o.schedule = { type: "recurring", rule: r };
        if (o.status === "explicit") o.status = "derived";
        break;
      }
      case "relative": {
        if (!top.data.obligations.some((x) => (x as { id?: string })?.id === s.to) || s.to === o.id) {
          unresolve("relative_target", `"${o.title}" is relative to an item that isn't in the result.`, "Date depends on another item.");
          break;
        }
        const t = checkTime(s.time, s.timeBasis, "unknown", "the relative date");
        o.schedule = { ...s, time: t.time, timeBasis: t.basis };
        if (o.status === "explicit") o.status = "derived";
        break;
      }
      case "finals":
        if (o.status === "explicit") o.status = "derived";
        break;
      case "unknown":
        o.status = "unresolved";
        review = true;
        break;
    }

    // Dates far outside the term are suspicious (a past year's page, an example date).
    if (ctx.term && o.schedule.type === "point") {
      const d = DateTime.fromISO(o.schedule.due.date, { zone: ctx.timezone });
      const start = DateTime.fromISO(ctx.term.startDate, { zone: ctx.timezone }).minus({ days: 21 });
      const end = DateTime.fromISO(ctx.term.endDate, { zone: ctx.timezone }).plus({ days: 21 });
      if (d < start || d > end) {
        issues.push({ code: "outside_term", item: o.id, message: `"${o.title}" is dated outside ${ctx.term.name}.` });
        notes.push(`Outside ${ctx.term.name}.`);
        review = true;
      }
    }
    if (o.release) o.release = checkPoint(o.release, "the release") ?? null;
    if (o.late) o.late = checkPoint(o.late, "the late deadline") ?? null;
    o.precision = precisionOf(o);
    if (o.status === "unresolved") review = true;
    const authority = Math.max(0, ...o.evidence.map((e) => docById.get(e.document)?.authority ?? 0));
    out.push({ ...o, notes: [...new Set(notes)], review, authority, ...(unconfirmedHere && { unconfirmed: unconfirmedHere }) });
  }

  return { ok: true, obligations: reconcile(out, docById, issues), meetings, policies, issues, dropped, received: parsed.length };
}

function precisionOf(o: Obligation): Obligation["precision"] {
  const s = o.schedule;
  if (s.type === "point") return s.due.time ? "datetime" : "date";
  if (s.type === "window") return s.opens.time || s.closes.time ? "datetime" : "date";
  if (s.type === "week" || s.type === "finals") return "week";
  if (s.type === "recurring") return s.rule.time ? "datetime" : "date";
  if (s.type === "relative") return s.time ? "datetime" : "date";
  return "none";
}

function signature(o: Obligation): string {
  const s = o.schedule;
  if (s.type === "point") return `p:${s.due.date}:${s.due.time ?? ""}`;
  if (s.type === "window") return `w:${s.opens.date}:${s.closes.date}`;
  if (s.type === "week") return `k:${s.week}:${s.weekday ?? ""}`;
  if (s.type === "recurring") return `r:${s.rule.weekdays.join("")}:${s.rule.firstDate ?? s.rule.firstWeek ?? ""}`;
  if (s.type === "relative") return `x:${s.to}:${s.offsetDays}`;
  return s.type;
}

/**
 * Merges duplicates and settles conflicting dates for the same item. Items relative to another ("the
 * week after each quiz") are settled last, against what their target became: when the target was
 * merged away (one series reported in two chunks, say), they follow the copy that was kept.
 */
function reconcile(items: ValidatedObligation[], docs: Map<string, SourceDocument>, issues: ValidationIssue[]): ValidatedObligation[] {
  /** Id of a merged or superseded item → the item it became. */
  const became = new Map<string, string>();
  const resolve = (id: string) => {
    const seen = new Set<string>();
    while (became.has(id) && !seen.has(id)) {
      seen.add(id);
      id = became.get(id)!;
    }
    return id;
  };
  const follow = (o: ValidatedObligation): ValidatedObligation => {
    const s = o.schedule;
    if (s.type !== "relative") return o;
    const to = resolve(s.to);
    return to === s.to ? o : { ...o, schedule: { ...s, to } };
  };
  const fixed = settle(items.filter((o) => o.schedule.type !== "relative"), docs, issues, became);
  const relative = settle(items.filter((o) => o.schedule.type === "relative").map(follow), docs, issues, became);
  return [...fixed, ...relative.map(follow)];
}

function settle(items: ValidatedObligation[], docs: Map<string, SourceDocument>, issues: ValidationIssue[], became: Map<string, string>): ValidatedObligation[] {
  const groups = new Map<string, ValidatedObligation[]>();
  for (const o of items) {
    const key = `${normalizeTitle(o.title)}|${o.number ?? ""}|${o.kind}|${o.requirement}`;
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const out: ValidatedObligation[] = [];
  const newest = (o: ValidatedObligation) => Math.max(0, ...o.evidence.map((e) => Date.parse(docs.get(e.document)?.lastModified ?? "") || 0));
  for (const group of groups.values()) {
    // Same item, same schedule: one item with all its evidence.
    const bySig = new Map<string, ValidatedObligation>();
    for (const o of group) {
      const sig = signature(o);
      const prev = bySig.get(sig);
      if (!prev) {
        bySig.set(sig, o);
        continue;
      }
      issues.push({ code: "duplicate", item: o.id, message: `"${o.title}" was reported twice.` });
      became.set(o.id, prev.id);
      for (const e of o.evidence) if (prev.evidence.length < 6 && !prev.evidence.some((x) => x.quote === e.quote)) prev.evidence.push(e);
    }
    const distinct = [...bySig.values()];
    const dated = distinct.filter((o) => o.schedule.type !== "unknown" && o.schedule.type !== "recurring");
    // A series is not a competing date; an undated mention of a dated item adds nothing.
    const series = distinct.filter((o) => o.schedule.type === "recurring");
    if (dated.length) for (const o of distinct) if (o.schedule.type === "unknown") became.set(o.id, dated[0].id);
    if (dated.length <= 1) {
      out.push(...distinct.filter((o) => !(o.schedule.type === "unknown" && dated.length === 1)));
      continue;
    }
    out.push(...series);
    const rank = (o: ValidatedObligation) => [o.change ? 1 : 0, PRECISION_RANK[o.precision], o.authority, newest(o)];
    const sorted = dated.slice().sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] - ra[i];
      return 0;
    });
    const [best, second] = sorted;
    const tie = rank(best).every((v, i) => v === rank(second)[i]);
    if (tie) {
      issues.push({ code: "conflict", item: best.id, message: `The source gives different dates for "${best.title}".` });
      for (const o of dated) out.push({ ...o, review: true, notes: [...o.notes, "The source gives another date for this item."] });
      continue;
    }
    issues.push({ code: "conflict_resolved", item: best.id, message: `Kept one date for "${best.title}" (${best.change ? "announced change" : "more specific or more authoritative source"}).` });
    for (const o of dated) if (o !== best) became.set(o.id, best.id);
    out.push({ ...best, notes: [...best.notes, "The source also gives another date for this item."] });
  }
  return out;
}
