/**
 * Weeks and days a source says a recurring kind of work skips: "No homework this week" under a week's
 * heading or row, "Homework is due every Tuesday, except Week 5", "No quiz during midterm week", "No
 * reading responses over Thanksgiving break". Code places each one on the term calendar and the
 * recurrence engine leaves those occurrences out. A stated item is never removed.
 *
 * Nothing is assumed: a holiday or an exam week is not a week without work unless the source says so.
 * When the source names a skip that code can't place (a break the term calendar doesn't have, a midterm
 * without a date), nothing is removed; the occurrences it could cover go to Review instead.
 */
import { DateTime } from "luxon";
import { findDates, type DateContext, type FoundDate } from "./dates";
import { inferType, typeFamily } from "./normalize";
import { academicWeek } from "./recurrence";
import type { Candidate } from "./types";

const WORK_NOUN =
  "homeworks?|hw|assignments?|problem\\s+sets?|psets?|quiz(?:zes)?|labs?|reading\\s+responses?|responses?|reflections?|worksheets?|discussion\\s+posts?|posts?|exercises?|journals?|memos?|work|deliverables?";
/** "no homework", "no new assignments", "there will be no quiz". */
const NO_WORK = new RegExp(`\\bno\\s+(?:new\\s+|more\\s+|weekly\\s+|written\\s+|online\\s+|in-class\\s+)?(${WORK_NOUN})\\b`, "gi");
/** "homework is cancelled", "this week's quiz is canceled". */
const CANCELLED_WORK = new RegExp(`\\b(${WORK_NOUN})\\b[^.;]{0,30}?\\b(?:is|are|has been|have been|will be)\\s+(?:cancel+ed|skipped)\\b`, "gi");
/** "… every Tuesday, except Week 5" / "except during midterm week" / "except Thanksgiving". */
const EXCEPT = /\bexcept(?:\s+(?:for|in|on|during|over))?\s+([^.;]{1,80})/i;
const WEEK_LIST = /\b(?:weeks?|wks?)\.?\s*(\d{1,2}(?:\s*(?:,|and|&|or)\s*\d{1,2})*)/i;
const MIDTERM = /\bmid-?terms?\b/i;
const FINALS = /\bfinals?\b|\bfinal\s+exams?\b|\bexam\s+(?:week|period)\b/i;
const BREAK = /\b(thanksgiving|spring\s+break|fall\s+break|winter\s+break|autumn\s+break|reading\s+(?:week|period|days?)|recess|veterans\s+day|labor\s+day|memorial\s+day|presidents'?\s+day|mlk|martin\s+luther\s+king|cesar\s+chavez|juneteenth|independence\s+day|holidays?|break)\b/i;
/** A generic word for work covers every kind of submitted work, not quizzes, labs or exams. */
const GENERIC = /^(assignments?|work|deliverables?)$/i;
const WORK_FAMILIES = new Set(["work", "reading", "discussion", "project", "other"]);

/** A block that says something is skipped, with where the extractor stood when it read it. */
export interface SkipStatement {
  text: string;
  /** A heading, table row or short line: it speaks for the week it sits under. */
  short: boolean;
  /** The week heading or row it sits under. */
  week: number | null;
  /** The date heading or row date it sits under. */
  date: FoundDate | null;
}

export interface Exclusion {
  /** Families it applies to. */
  families: Set<string>;
  /** "homework", for notes. */
  noun: string;
  weeks: Set<number>;
  dates: Set<string>;
  /** Weeks of a named break that only partly cover a week: occurrences there are checked by a person. */
  nearWeeks: Set<number>;
  /** The source names a skip code can't place on the calendar. */
  unplaced: boolean;
  /** The source's wording, for notes ("Thanksgiving break", "midterm week"). */
  reason: string;
}

/**
 * Whether the item named at `titleIndex` is the one a skip negates: "No homework" names no homework, and
 * "Homework 3 due Oct 20 (no homework the week after)" still names Homework 3.
 */
/** Words that say an item won't happen. */
const CANCELLED = /\b(cancel+ed|cancel+ing|will\s+not\s+be\s+(?:due|collected|assigned|graded)|no\s+longer\s+(?:due|required|assigned)|has\s+been\s+(?:removed|dropped))\b/i;
/** A meeting called off ("class is cancelled"), which says nothing about work due that day. */
const MEETING_OFF = /\b(class(?:es)?|lectures?|sections?|discussions?|office\s+hours?|lab\s+sections?)\b[^.;]{0,20}\b(?:cancel+ed|called\s+off)\b/i;

/**
 * The sentence naming the item at `titleIndex` says the item itself is cancelled ("Project 2 (due
 * Nov 13) is cancelled.", "Quiz 4 — CANCELLED"), not a class meeting that day.
 */
export function cancelledAt(text: string, titleIndex: number): boolean {
  const s = sentenceAround(text, titleIndex);
  return CANCELLED.test(s) && !MEETING_OFF.test(s) && !POLICY.test(s);
}

export function negatedAt(text: string, titleIndex: number): boolean {
  for (const re of [NO_WORK, CANCELLED_WORK]) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      if (titleIndex >= start && titleIndex < start + m[0].length && !POLICY.test(sentenceAround(text, start))) return true;
    }
  }
  return false;
}

/** Whether a block may state a skip: cheap test before reading it. */
export function mayStateSkip(text: string): boolean {
  return /\bno\s/i.test(text) || /\bexcept\b/i.test(text) || /\bcancel+ed\b|\bskipped\b/i.test(text);
}

function familiesOf(noun: string): Set<string> {
  const n = noun.toLowerCase().replace(/\s+/g, " ");
  if (GENERIC.test(n)) return new Set(WORK_FAMILIES);
  return new Set([typeFamily(inferType(n))]);
}

function sentenceAround(text: string, index: number): string {
  const before = text.slice(0, index);
  const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("; "), before.lastIndexOf("\n")) + 1;
  const rest = text.slice(index);
  const m = rest.match(/[.;!?](?:\s|$)|\n/);
  return text.slice(start, m ? index + (m.index ?? rest.length) : text.length);
}

interface Placed {
  weeks: number[];
  dates: string[];
  nearWeeks: number[];
  reason: string;
  unplaced: boolean;
}

/** Not a skip: "no homework will be accepted late", "no work is graded twice". */
const POLICY = /\b(accept(?:ed)?|late|extensions?|credit|grades?|graded|dropp?ed|collaborat\w*|allowed|penalt\w*|copied|resubmi\w*|regrades?|exceptions?)\b/i;
/** A skip bounded on one side ("no homework until Week 3") isn't a list of weeks. */
const BOUNDED = /\b(until|before|after|starting|from|through|beginning)\b/i;

/**
 * Where a skip falls: weeks or days the clause names, the week it sits under, an exam week the document
 * dates, a break the term calendar names. Unplaced when none of them says.
 */
function place(clause: string, st: SkipStatement, ctx: DateContext, exams: Candidate[], inSentence: boolean): Placed {
  const zone = ctx.timezone;
  const weekOf = (d: DateTime) => academicWeek(d, ctx.term, zone);
  const none = (reason: string): Placed => ({ weeks: [], dates: [], nearWeeks: [], reason, unplaced: true });
  const at = (weeks: number[], reason: string, dates: string[] = [], nearWeeks: number[] = []): Placed => ({ weeks, dates, nearWeeks, reason, unplaced: false });
  if (BOUNDED.test(clause)) return none("some weeks");
  const wl = clause.match(WEEK_LIST);
  if (wl) return ctx.term?.week1Start ? at((wl[1].match(/\d{1,2}/g) ?? []).map(Number), wl[0].trim()) : none(wl[0].trim());
  if (/\bfirst\s+week\b/i.test(clause)) return ctx.term?.week1Start ? at([1], "the first week") : none("the first week");
  const dated = findDates(clause, ctx).filter((d) => d.dayCertain);
  if (dated.length) {
    const days: string[] = [];
    // "No homework Nov 23–27": every day of a written range.
    for (const d of dated) for (let x = d.at.startOf("day"); x <= (d.end ?? d.at).startOf("day"); x = x.plus({ days: 1 })) days.push(x.toISODate()!);
    // One date names its week ("No homework due Oct 13"); a range names its days.
    const w = dated.length === 1 && !dated[0].end ? weekOf(dated[0].at) : null;
    return at(w != null ? [w] : [], dated.map((d) => d.text).join(", "), days);
  }
  // The week a heading or row line sits under; a long paragraph may sit far from it.
  const here = !inSentence && (st.short || /\bthis\s+week\b/i.test(clause)) ? (st.week ?? (st.date ? weekOf(st.date.at) : null)) : null;
  if (MIDTERM.test(clause)) {
    const all = exams.filter((c) => /\bmid-?term/i.test(c.title));
    const weeks = [...new Set(all.filter((c) => c.dueAt || c.startAt).map((c) => weekOf(DateTime.fromISO((c.dueAt ?? c.startAt)!, { zone }))).filter((w): w is number => w != null))];
    if (here != null && weeks.includes(here)) return at([here], "midterm week");
    // Every midterm dated, and one week or "midterm weeks".
    if (weeks.length && all.every((c) => c.dueAt || c.startAt) && (weeks.length === 1 || /\bmid-?terms\b/i.test(clause))) return at(weeks, "midterm week");
    return here != null ? at([here], "midterm week") : none("midterm week");
  }
  const brk = clause.match(BREAK);
  if (brk) {
    const word = brk[1].toLowerCase().replace(/\s+/g, " ");
    const holidays = ctx.term?.holidays ?? [];
    if (/^(holidays?|break|recess)$/.test(word)) {
      if (here != null) return at([here], brk[0]);
      // "Every Tuesday except holidays": the term's holidays.
      return inSentence && holidays.length ? at([], "holidays", holidays.map((h) => h.date)) : none(brk[0]);
    }
    const key = word.replace(/ (break|week|period|days?)$/, "");
    const named = holidays.filter((h) => h.name.toLowerCase().includes(key));
    if (!named.length) return here != null ? at([here], brk[0]) : none(brk[0]);
    const dates = named.map((h) => h.date);
    const nearWeeks = [...new Set(dates.map((d) => weekOf(DateTime.fromISO(d, { zone }))).filter((w): w is number => w != null))];
    if (here != null && nearWeeks.includes(here)) return at([here], brk[0]);
    return at([], brk[0], dates, nearWeeks);
  }
  if (FINALS.test(clause)) {
    // A term-bounded series already stops before finals; a stated one is cut at the finals window.
    const t = ctx.term;
    if (!t?.finalsStart || !t.finalsEnd) return none("finals week");
    const dates: string[] = [];
    for (let x = DateTime.fromISO(t.finalsStart, { zone }); x <= DateTime.fromISO(t.finalsEnd, { zone }); x = x.plus({ days: 1 })) dates.push(x.toISODate()!);
    return at([], "finals week", dates);
  }
  if (here != null) return at([here], st.week != null ? `Week ${st.week}` : (st.date?.text ?? "that week"));
  return none("some weeks");
}

/** Every skip the statements state, placed on the term calendar. */
export function resolveSkips(statements: SkipStatement[], ctx: DateContext, candidates: Candidate[]): Exclusion[] {
  const exams = candidates.filter((c) => ["midterm", "exam"].includes(c.type) && !c.seriesKey);
  const out: Exclusion[] = [];
  for (const st of statements) {
    const found: Array<{ noun: string; index: number }> = [];
    for (const m of st.text.matchAll(NO_WORK)) found.push({ noun: m[1], index: m.index ?? 0 });
    for (const m of st.text.matchAll(CANCELLED_WORK)) found.push({ noun: m[1], index: m.index ?? 0 });
    for (const { noun, index } of found) {
      const clause = sentenceAround(st.text, index);
      if (POLICY.test(clause)) continue;
      const p = place(clause, st, ctx, exams, false);
      out.push({ families: familiesOf(noun), noun: noun.toLowerCase(), weeks: new Set(p.weeks), dates: new Set(p.dates), nearWeeks: new Set(p.nearWeeks), unplaced: p.unplaced, reason: p.reason });
    }
    const ex = st.text.match(EXCEPT);
    if (ex) {
      // The kind of work is the one the sentence is about ("Homework is due every Tuesday, except …").
      const sentence = sentenceAround(st.text, ex.index ?? 0);
      const noun = sentence.slice(0, sentence.toLowerCase().indexOf("except")).match(new RegExp(`\\b(${WORK_NOUN})\\b`, "i"))?.[1];
      if (noun) {
        const p = place(ex[1], st, ctx, exams, true);
        out.push({ families: familiesOf(noun), noun: noun.toLowerCase(), weeks: new Set(p.weeks), dates: new Set(p.dates), nearWeeks: new Set(p.nearWeeks), unplaced: p.unplaced, reason: p.reason });
      }
    }
  }
  return out;
}

/** The weeks and days a series of this type skips, for the recurrence engine. */
export function exceptFor(type: Candidate["type"], skips: Exclusion[]): Array<{ date?: string; week?: number; reason?: string }> {
  const fam = typeFamily(type);
  const out: Array<{ date?: string; week?: number; reason?: string }> = [];
  for (const s of skips) {
    if (!s.families.has(fam)) continue;
    for (const week of s.weeks) out.push({ week, reason: s.reason });
    for (const date of s.dates) out.push({ date, reason: s.reason });
  }
  return out;
}

/**
 * Occurrences code generated from a rule (not ones the source states) that a skip leaves in doubt: in
 * the week of a break that doesn't cover their day, or under a skip code couldn't place. They stay, and
 * Review says why.
 */
export function flagDoubtful(cands: Candidate[], skips: Exclusion[], ctx: DateContext): void {
  if (!skips.length) return;
  for (const c of cands) {
    if (!c.seriesKey || c.dateStatus !== "derived" || !c.dueAt) continue;
    const fam = typeFamily(c.type);
    const week = academicWeek(DateTime.fromISO(c.dueAt, { zone: ctx.timezone }), ctx.term, ctx.timezone);
    const s = skips.find((x) => x.families.has(fam) && (x.unplaced || (week != null && x.nearWeeks.has(week))));
    if (!s) continue;
    c.confidence = Math.min(c.confidence, 0.45);
    const note = s.unplaced ? `The source skips ${s.noun} in ${s.reason} without saying when.` : `The source skips ${s.noun} during ${s.reason}.`;
    if (!(c.warnings ?? []).includes(note)) c.warnings = [...(c.warnings ?? []), note];
  }
}

/**
 * A rule ("homework is due every Tuesday") next to a list of the items themselves: the list says which
 * weeks have one. An unnumbered occurrence the rule adds before the list's last item, in a week the
 * list leaves out, isn't one the source gives. Later ones stay: the rule still covers them.
 */
export function trimToListedWeeks(cands: Candidate[]): Candidate[] {
  const series = new Map<string, Candidate[]>();
  for (const c of cands) if (c.seriesKey && c.dateStatus === "derived" && c.dueAt && !c.number) series.set(c.seriesKey, [...(series.get(c.seriesKey) ?? []), c]);
  if (!series.size) return cands;
  const day = (c: Candidate) => DateTime.fromISO(c.dueAt!, { zone: c.timezone ?? "UTC" });
  const drop = new Set<Candidate>();
  for (const occ of series.values()) {
    const fam = typeFamily(occ[0].type);
    const weekdays = new Set(occ.map((c) => day(c).weekday));
    const listed = cands.filter((c) => !c.seriesKey && c.dueAt && typeFamily(c.type) === fam && weekdays.has(day(c).weekday));
    if (listed.length < 2) continue;
    const last = listed.map((c) => day(c).toISODate()!).sort().at(-1)!;
    for (const c of occ) if (day(c).toISODate()! <= last) drop.add(c);
  }
  return drop.size ? cands.filter((c) => !drop.has(c)) : cands;
}
