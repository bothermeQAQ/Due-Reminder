/**
 * Document-level reading of recurring obligations, class meetings and course-wide due times.
 *
 * A syllabus often states one series across several sentences or blocks:
 *   "Discussion: Fridays, 4:00–4:50pm … This is where the weekly quizzes are held."
 *   "There will be 8 weekly quizzes … at the beginning of discussion section … The first quiz is on Friday, October 2."
 *   "… each quiz will be timed to take 10 minutes."
 * Per-sentence extraction sees a single quiz. This module collects the facts per kind of item
 * (count, frequency, first occurrence, weekday, time from a meeting or a due-time rule, duration)
 * and returns recurrence rules for intelligence/recurrence.ts to expand. Nothing here is specific
 * to a course: every fact must be written in the document, and a series is only built when the
 * document says it repeats.
 */
import { findRecurrence, findDates, normalizeDateText, weekdayIndex, type DateContext } from "./dates";
import type { TextBlock } from "./extract";
import { inferType } from "./normalize";
import type { TaskType } from "./types";

export interface Clock {
  hour: number;
  minute: number;
}

export interface MeetingInfo {
  /** Lower-case meeting name: "discussion", "lecture", "lab". */
  name: string;
  weekdays: number[];
  start: Clock;
  end: Clock | null;
  evidence: string;
  block: number;
}

export interface PolicyInfo {
  /** Singular kind phrase the rule covers: "assignment", "participation assignment". */
  appliesTo: string;
  weekday: number | null;
  time: Clock;
  /** "each Sunday" / "every week": an item exists every week, not only a default for listed items. */
  everyWeek: boolean;
  evidence: string;
  block: number;
}

export interface SeriesInfo {
  /** Singular kind phrase: "quiz", "participation assignment". */
  noun: string;
  /** Title base: "Quiz", "Participation Assignment". */
  base: string;
  type: TaskType;
  weekdays: number[];
  time: Clock | null;
  timeBasis: "stated" | "course_policy" | "meeting" | "none";
  durationMinutes: number | null;
  firstDate: string | null;
  firstWeek: number | null;
  count: number | null;
  numbered: boolean;
  optional: boolean;
  evidence: string[];
  block: number;
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, twenty: 20 };
const MEETING_NOUN = "(lectures?|discussions?|discussion sections?|sections?|labs?|laboratory|recitations?|tutorials?|seminars?|studios?|class(?:es)?)";
const CORE = "assignments?|homeworks?|problem sets?|psets?|labs?|quiz(?:zes)?|projects?|reports?|reflections?|responses?|worksheets?|exercises?|essays?|papers?|discussion posts?|questions?|checkpoints?|milestones?|readings?|journals?|memos?";
const MODIFIER = "(?:[A-Za-z][a-z]+(?:-[a-z]+)?\\s+){0,2}?";
/** Words that make a different series ("redemption quiz", "practice exam"): left to people or semantic extraction. */
const OTHER_SERIES = /\b(redemption|practice|make-?up|review|sample|pop|bonus|extra[- ]credit|mock|optional)\b/i;
const DROP_WORDS = /\b(the|all|your|our|these|those|each|every|any|weekly|bi-?weekly|daily|also|there|will|be|are|is|of|in|on|and|other|regular|individual|required)\b/gi;
const WEEKDAY = "(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?";

function singular(word: string): string {
  return word
    .replace(/zzes$/i, "z")
    .replace(/(ch|sh|x)es$/i, "$1")
    .replace(/ies$/i, "y")
    .replace(/(?<!s)s$/i, "");
}

/** "Participation Assignments" → "participation assignment"; "the weekly quizzes" → "quiz". */
export function kindNoun(phrase: string): string {
  const words = phrase.replace(DROP_WORDS, " ").replace(/[^A-Za-z\s-]/g, " ").trim().split(/\s+/).filter(Boolean);
  return words.map((w, i) => (i === words.length - 1 ? singular(w) : w)).join(" ").toLowerCase();
}

function titleCase(s: string): string {
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** "4:00pm", "11:59 PM", "11.59pm", "noon", "midnight" (11:59 PM of that day), "23:59". */
export function parseClock(text: string): Clock | null {
  const t = normalizeDateText(text).toLowerCase();
  if (/\bnoon\b/.test(t)) return { hour: 12, minute: 0 };
  if (/\bmidnight\b/.test(t)) return { hour: 23, minute: 59 };
  const m = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/.exec(t);
  if (m) {
    const h = Number(m[1]);
    if (h < 1 || h > 12) return null;
    return { hour: (h % 12) + (m[3] === "pm" ? 12 : 0), minute: m[2] ? Number(m[2]) : 0 };
  }
  const h24 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(t);
  return h24 ? { hour: Number(h24[1]), minute: Number(h24[2]) } : null;
}

/** "4:00–4:50pm" → 16:00–16:50; "11–12:20pm" → 11:00–12:20. */
export function parseTimeRange(text: string): { start: Clock; end: Clock | null } | null {
  const t = normalizeDateText(text).toLowerCase();
  const r = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/.exec(t);
  if (r) {
    const endH = Number(r[4]);
    const end = { hour: (endH % 12) + (r[6] === "pm" ? 12 : 0), minute: r[5] ? Number(r[5]) : 0 };
    const sh = Number(r[1]);
    let startMer = r[3] ?? r[6];
    let start = { hour: (sh % 12) + (startMer === "pm" ? 12 : 0), minute: r[2] ? Number(r[2]) : 0 };
    if (!r[3] && start.hour * 60 + start.minute > end.hour * 60 + end.minute) {
      startMer = "am";
      start = { hour: sh % 12, minute: start.minute };
    }
    return { start, end };
  }
  const single = parseClock(t);
  return single ? { start: single, end: null } : null;
}

/** Weekdays named at the start of a schedule phrase: "Tuesdays and Thursdays", "Tu/Th", "MWF". */
function parseWeekdays(text: string): number[] {
  const out = new Set<number>();
  const head = text.split(/\d/)[0];
  for (const m of head.matchAll(new RegExp(`\\b${WEEKDAY}s?\\b`, "gi"))) {
    const i = weekdayIndex(m[0]);
    if (i !== null) out.add(i);
  }
  if (out.size) return [...out].sort();
  const compact = /\b((?:M|Tu|T|W|Th|R|F|Sa|Su)(?:\s*\/\s*|\s*)?){1,5}\b/.exec(head.trim());
  if (compact) {
    const codes = compact[0].replace(/[\s/]/g, "").match(/Th|Tu|Sa|Su|M|T|W|R|F/g) ?? [];
    const map: Record<string, number> = { M: 0, Tu: 1, T: 1, W: 2, Th: 3, R: 3, F: 4, Sa: 5, Su: 6 };
    for (const c of codes) out.add(map[c]);
  }
  return [...out].sort();
}

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"(])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Recurring class meetings: "Discussion: Fridays, 4:00–4:50pm in …", "Lecture meets TuTh 5–6:20pm". */
export function findMeetings(blocks: TextBlock[]): MeetingInfo[] {
  const out: MeetingInfo[] = [];
  const re = new RegExp(`^\\W*${MEETING_NOUN}\\b[^:\\n]{0,30}?(?::|\\s[-–—]\\s|\\s+(?:meets?|is held|are held|takes place)\\b(?:\\s+on)?)\\s*(.{3,120})`, "i");
  blocks.forEach((b, block) => {
    const first = sentences(b.text)[0] ?? "";
    const m = re.exec(first);
    if (!m || /office\s+hours?/i.test(first)) return;
    const rest = m[2];
    const weekdays = parseWeekdays(rest);
    const range = parseTimeRange(rest);
    if (!weekdays.length || !range) return;
    const name = singular(m[1].toLowerCase().replace(/\s+sections?$/, ""));
    out.push({ name: name === "laboratory" ? "lab" : name, weekdays, start: range.start, end: range.end, evidence: b.text.trim().slice(0, 300), block });
  });
  return out;
}

const KIND_PHRASE = `(${MODIFIER}(?:${CORE}))`;

/**
 * Course-wide due times: "Assignments are due on Mondays at 11:59PM", "Participation Assignments are
 * due on each Sunday by 11.59pm", "they will always be due on Tuesday at 11:59 pm" (the subject comes
 * from the previous sentence).
 */
export function findPolicies(blocks: TextBlock[]): PolicyInfo[] {
  const out: PolicyInfo[] = [];
  const subject = new RegExp(`${KIND_PHRASE}\\s+(?:are|is|will(?:\\s+always)?\\s+be|must\\s+be\\s+submitted|should\\s+be\\s+submitted)\\b`, "i");
  const pronoun = /\b(they|these|all of them|each one|it)\s+(?:are|is|will(?:\s+always)?\s+be)\b/i;
  const lastKind = new RegExp(`\\b${KIND_PHRASE}\\b`, "gi");
  blocks.forEach((b, block) => {
    const texts = b.kind === "table_row" && b.header?.length ? [...new Set(b.header)] : [b.text];
    let previousNoun: string | null = null;
    for (const s of texts.flatMap(sentences)) {
      const due = /\bdue\b/i.test(s);
      const time = due ? parseClock(s.slice(s.search(/\bdue\b/i))) : null;
      let noun: string | null = null;
      const subj = subject.exec(s);
      const pro = pronoun.exec(s);
      if (subj && subj.index < s.search(/\bdue\b/i)) noun = kindNoun(subj[1]);
      else if (pro) {
        const before = [...s.slice(0, pro.index).matchAll(lastKind)];
        noun = before.length ? kindNoun(before[before.length - 1][1]) : previousNoun;
      }
      if (due && time && noun && !OTHER_SERIES.test(noun)) {
        const after = s.slice(s.search(/\bdue\b/i));
        const wd = new RegExp(`\\b(each|every)?\\s*${WEEKDAY}s?\\b`, "i").exec(after);
        const weekday = wd ? weekdayIndex(wd[2]) : null;
        const everyWeek = !!wd?.[1] || /\b(every|each)\s+week\b/i.test(s);
        out.push({ appliesTo: noun, weekday, time, everyWeek, evidence: s.slice(0, 300), block });
      }
      const kinds = [...s.matchAll(lastKind)];
      if (kinds.length) previousNoun = kindNoun(kinds[kinds.length - 1][1]);
    }
  });
  // The same rule repeated (a header on every table row): keep one.
  const seen = new Set<string>();
  return out.filter((p) => {
    const k = `${p.appliesTo}|${p.weekday}|${p.time.hour}:${p.time.minute}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Most specific policy for an item: "participation assignment" before "assignment". */
export function policyFor(policies: PolicyInfo[], title: string, type: TaskType, weekday: number | null): PolicyInfo | null {
  const t = title.toLowerCase();
  const fits = policies.filter((p) => {
    if (p.weekday !== null && weekday !== null && p.weekday !== weekday) return false;
    const words = p.appliesTo.split(" ");
    const core = words[words.length - 1];
    const modifiers = words.slice(0, -1);
    const coreFits = t.includes(core) || inferType(core) === type || (core === "assignment" && ["assignment", "homework"].includes(type));
    return coreFits && modifiers.every((m) => t.includes(m));
  });
  // A rule for "assignments" doesn't cover "participation assignments" when a rule for those exists.
  const specific = fits.filter((p) => p.appliesTo.split(" ").length > 1);
  const pool = specific.length ? specific : fits.filter((p) => !policies.some((q) => q !== p && q.appliesTo.split(" ").length > 1 && q.appliesTo.endsWith(p.appliesTo) && t.includes(q.appliesTo.split(" ")[0])));
  return pool.sort((a, b) => b.appliesTo.length - a.appliesTo.length)[0] ?? null;
}

interface Facts {
  statedTime?: Clock;
  noun: string;
  count: number | null;
  weekly: boolean;
  firstDate: string | null;
  firstWeek: number | null;
  weekdays: number[];
  meeting: { name: string; at: "start" | "end" | "during" } | null;
  durationMinutes: number | null;
  numbered: boolean;
  optional: boolean;
  evidence: string[];
  block: number;
}

/**
 * Recurring series stated across a document. Only kinds the document says repeat ("8 weekly
 * quizzes", "due each Sunday") become series; a plain due-time default ("assignments are due on
 * Mondays at 11:59 PM") is a policy, not a series.
 */
export function findSeries(blocks: TextBlock[], ctx: DateContext): { series: SeriesInfo[]; meetings: MeetingInfo[]; policies: PolicyInfo[] } {
  const meetings = findMeetings(blocks);
  const policies = findPolicies(blocks);
  const facts = new Map<string, Facts>();
  const get = (noun: string, block: number): Facts => {
    let f = facts.get(noun);
    if (!f) {
      f = { noun, count: null, weekly: false, firstDate: null, firstWeek: null, weekdays: [], meeting: null, durationMinutes: null, numbered: false, optional: false, evidence: [], block };
      facts.set(noun, f);
    }
    return f;
  };
  const note = (f: Facts, s: string) => {
    if (!f.evidence.includes(s)) f.evidence.push(s.slice(0, 300));
  };
  const countRe = new RegExp(`\\b(\\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")})\\s+(weekly\\s+|bi-?weekly\\s+)?${KIND_PHRASE}\\b`, "gi");
  const firstRe = new RegExp(`\\b(?:the\\s+)?first\\s+${KIND_PHRASE}\\s+(?:is|will\\s+be|takes\\s+place|is\\s+held|is\\s+due|happens)\\b`, "i");
  const meetingRe = new RegExp(`\\b(?:at|during|in)\\s+(?:the\\s+)?(?:(beginning|start|end)\\s+of\\s+)?(?:each\\s+|every\\s+|your\\s+|the\\s+)?${MEETING_NOUN}\\b`, "i");
  const kindRe = new RegExp(`\\b${KIND_PHRASE}\\b`, "gi");

  blocks.forEach((b, block) => {
    if (b.kind === "heading") return;
    let lastNoun: string | null = null;
    for (const s of sentences(b.text)) {
      const found = [...s.matchAll(kindRe)].map((m) => ({ noun: kindNoun(m[1]), raw: m[1], index: m.index }));
      const nouns = found.map((f) => f.noun).filter((n) => n && !OTHER_SERIES.test(n));
      const lead = nouns[0] ?? (/^\s*(?:they|these|each one|it)\b/i.test(s) || /\beach\s+(?:one|of them)\b/i.test(s) ? lastNoun : null);
      // "8 weekly quizzes", "quizzes are held every week".
      for (const k of found) {
        const f = facts.get(k.noun);
        if (!f) continue;
        if (/\bweekly\s+$/i.test(s.slice(Math.max(0, k.index - 12), k.index)) || (nouns.length === 1 && /\b(?:every|each)\s+week\b/i.test(s))) f.weekly = true;
      }
      for (const m of s.matchAll(countRe)) {
        const noun = kindNoun(m[3]);
        if (!noun || OTHER_SERIES.test(m[3])) continue;
        // "the lowest 2 quizzes are dropped", "up to 3 labs": not how many there are.
        if (/\b(lowest|highest|drop(?:ped)?|best|worst|top|last|up\s+to|at\s+most|at\s+least|only|miss(?:ed)?|late)\s+$/i.test(s.slice(Math.max(0, m.index - 16), m.index))) continue;
        const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1].toLowerCase()];
        if (!n || n < 2 || n > 40) continue;
        const f = get(noun, block);
        if (f.count === null || m[2]) f.count = n;
        if (m[2] && /^weekly/i.test(m[2])) f.weekly = true;
        note(f, s);
      }
      const first = firstRe.exec(s);
      if (first) {
        const noun = kindNoun(first[1]);
        const d = findDates(s.slice(first.index), ctx).find((x) => x.dayCertain);
        const wk = /\b(?:in\s+)?week\s+(\d{1,2})\b/i.exec(s.slice(first.index));
        if (noun && (d || wk)) {
          const f = get(noun, block);
          if (d) f.firstDate = d.at.toISODate();
          else if (wk) f.firstWeek = Number(wk[1]);
          note(f, s);
        }
      }
      if (lead) {
        const f = facts.get(lead);
        if (f) {
          const recurrence = findRecurrence(s);
          if (recurrence && nouns.length === 1 && !OTHER_SERIES.test(s) && !/\b(?:biweekly|bi-weekly|every other)\b/i.test(s)) {
            f.weekly = true;
            if (!f.weekdays.includes(recurrence.weekday)) f.weekdays.push(recurrence.weekday);
            if (recurrence.hasTime) f.statedTime = { hour: recurrence.hour, minute: recurrence.minute };
            note(f, s);
          }
          const mm = meetingRe.exec(s);
          if (mm && /\b(held|given|taken|take place|at the (?:beginning|start|end)|during)\b/i.test(s)) {
            f.meeting = { name: singular(mm[2].toLowerCase().replace(/\s+sections?$/, "")), at: mm[1] ? (mm[1].toLowerCase() === "end" ? "end" : "start") : "during" };
            note(f, s);
          }
          const dur = /\b(?:timed\s+to\s+take|take|last|lasts|be|is)\s+(\d{1,3})\s*-?\s*min(?:ute)?s?\b/i.exec(s) ?? /\b(\d{1,3})-minute\b/i.exec(s);
          if (dur) {
            f.durationMinutes = Number(dur[1]);
            note(f, s);
          }
          if (/\b(optional|not required|extra credit)\b/i.test(s)) f.optional = true;
          if (new RegExp(`\\b${f.noun.split(" ").pop()}\\s*0*\\d{1,2}\\b`, "i").test(s.replace(/zzes\b/gi, "z"))) f.numbered = true;
        }
      }
      if (nouns.length) lastNoun = nouns[nouns.length - 1];
    }
  });

  // A meeting line can name the items held in it: "Discussion: Fridays … This is where the weekly quizzes are held."
  for (const m of meetings) {
    for (const s of sentences(blocks[m.block].text)) {
      for (const k of s.matchAll(kindRe)) {
        const f = facts.get(kindNoun(k[1]));
        if (f && /\b(held|given|taken|take place|happen)\b/i.test(s)) {
          f.meeting ??= { name: m.name, at: "during" };
          if (/\bweekly\b/i.test(s)) f.weekly = true;
          note(f, s);
        }
      }
    }
  }

  // Due-time rules that say an item exists every week ("due on each Sunday").
  for (const p of policies) {
    if (!p.everyWeek || p.weekday === null) continue;
    const f = get(p.appliesTo, p.block);
    f.weekly = true;
    if (!f.weekdays.includes(p.weekday)) f.weekdays.push(p.weekday);
    note(f, p.evidence);
  }

  const out: SeriesInfo[] = [];
  for (const f of facts.values()) {
    if (!f.weekly) continue;
    const meeting = f.meeting ? meetings.find((m) => m.name === f.meeting!.name) ?? meetings.find((m) => m.name.startsWith(f.meeting!.name) || f.meeting!.name.startsWith(m.name)) : undefined;
    const policy = policyFor(policies, f.noun, inferType(f.noun), null);
    let weekdays = f.weekdays;
    if (f.firstDate) weekdays = [new Date(`${f.firstDate}T12:00:00Z`).getUTCDay() === 0 ? 6 : new Date(`${f.firstDate}T12:00:00Z`).getUTCDay() - 1];
    else if (!weekdays.length && policy?.weekday != null) weekdays = [policy.weekday];
    else if (!weekdays.length && meeting) weekdays = meeting.weekdays.length === 1 ? meeting.weekdays : [];
    if (!weekdays.length) continue;
    let time: Clock | null = null;
    let timeBasis: SeriesInfo["timeBasis"] = "none";
    let duration = f.durationMinutes;
    if (f.statedTime) {
      time = f.statedTime;
      timeBasis = "stated";
    } else if (meeting && weekdays.every((w) => meeting.weekdays.includes(w))) {
      time = f.meeting!.at === "end" && meeting.end ? meeting.end : meeting.start;
      timeBasis = "meeting";
      if (f.meeting!.at === "during" && !duration && meeting.end) duration = (meeting.end.hour * 60 + meeting.end.minute) - (meeting.start.hour * 60 + meeting.start.minute);
      if (!f.evidence.includes(meeting.evidence)) f.evidence.unshift(meeting.evidence);
    } else if (policy && (policy.weekday === null || weekdays.includes(policy.weekday))) {
      time = policy.time;
      timeBasis = "course_policy";
      if (!f.evidence.includes(policy.evidence)) f.evidence.push(policy.evidence);
    }
    const base = titleCase(f.noun);
    out.push({
      noun: f.noun,
      base,
      type: inferType(f.noun),
      weekdays,
      time,
      timeBasis,
      durationMinutes: time ? duration : null,
      firstDate: f.firstDate,
      firstWeek: f.firstWeek,
      count: f.count,
      numbered: f.count !== null || f.numbered,
      optional: f.optional,
      evidence: f.evidence,
      block: f.block,
    });
  }
  return { series: out, meetings, policies };
}

const KIND_LETTER: Record<string, string> = { A: "Assignment", Q: "Quiz", E: "Exam", P: "Project", L: "Lab", R: "Report", S: "Set" };

/**
 * Abbreviations the document spells out by initials: "Participation Assignments" defines PA,
 * "Problem Sets" defines PS. Only two- and three-letter forms are read.
 */
export function abbreviationsOf(blocks: TextBlock[]): Map<string, string> {
  const out = new Map<string, string>();
  const text = blocks.flatMap((b) => [b.text, ...(b.header ?? [])]).join(" \n ");
  for (const m of text.matchAll(/\b([A-Z][a-z]{2,})\s+(?:([A-Z][a-z]{2,})\s+)?(Assignments?|Quiz(?:zes)?|Exams?|Projects?|Labs?|Reports?|Sets?)\b/g)) {
    const words = [m[1], m[2], m[3]].filter(Boolean) as string[];
    const phrase = words.map((w, i) => (i === words.length - 1 ? singular(w) : w)).join(" ");
    const abbr = words.map((w) => w[0]).join("");
    if (!out.has(abbr)) out.set(abbr, phrase);
    if (words.length === 3) {
      const two = `${words[1][0]}${words[2][0]}`;
      if (!out.has(two)) out.set(two, `${words[1]} ${singular(words[2])}`);
    }
  }
  return out;
}

/** "PA for Week 1 due …" → "PA 1 due …" when PA is a known abbreviation, so the item gets its number. */
export function weekNumbered(text: string, abbreviations: Map<string, string>): string {
  return text.replace(/\b([A-Za-z]{2,3})\s+for\s+week\s+(\d{1,2})\b/gi, (whole, abbr: string, week: string) => (abbr === abbr.toUpperCase() && abbreviations.has(abbr) ? `${abbr} ${week}` : whole));
}

/**
 * "PA 1" → "Participation Assignment 1" when the document spells out PA; "MA 4" in a column headed
 * "Methodology" → "Methodology Assignment 4". Unknown abbreviations stay as written.
 */
export function expandTitleAbbreviation(title: string, abbreviations: Map<string, string>, columnHeader?: string): string {
  const m = /^([A-Z]{2,3})\s*#?\s*(\d{1,3}[a-z]?)\b(.*)$/.exec(title);
  if (!m) return title;
  let phrase = abbreviations.get(m[1]);
  const column = columnHeader?.match(/^[^A-Za-z]*([A-Z][a-z]{3,})/)?.[1];
  if (!phrase && column && m[1].length === 2 && m[1][0] === column[0].toUpperCase() && KIND_LETTER[m[1][1]]) phrase = `${column} ${KIND_LETTER[m[1][1]]}`;
  return phrase ? `${phrase} ${m[2]}${m[3]}` : title;
}
