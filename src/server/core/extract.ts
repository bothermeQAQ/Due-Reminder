/**
 * Rule-based deadline extraction from unstructured text (syllabi, course pages, emails,
 * announcements). Deterministic and explainable: every candidate carries the exact text segment
 * it came from as evidence, plus a confidence score and warnings.
 */
import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import {
  type DateContext,
  type FoundDate,
  endOfDayLocal,
  findDates,
  findRecurrence,
  findWeekRefs,
  finalsWindow,
  mentionsFinalsWeek,
  pendingDeadline,
  normalizeDateText,
  toIso,
  weekWindow,
  weekdayInWeek,
} from "./dates";
import { cleanTitle, extractNumber, findCourseCodes, inferType, normalizeTitle, typeFamily } from "./normalize";
import { expandRecurrence } from "./recurrence";
import { abbreviationsOf, expandTitleAbbreviation, findSeries, policyFor, weekNumbered, type PolicyInfo, type SeriesInfo } from "./series";
import { cancelledAt, exceptFor, flagDoubtful, mayStateSkip, negatedAt, resolveSkips, trimToListedWeeks, type Exclusion, type SkipStatement } from "./exclusions";
import type { Candidate, DateStatus, Intent, SourceType, TaskType } from "./types";
import { EXAM_TYPES } from "./types";

export interface TextBlock {
  text: string;
  page?: number;
  kind?: "heading" | "line" | "table_row" | "list_item" | "paragraph";
  cells?: string[];
  header?: string[];
  level?: number;
}

export interface ExtractContext extends DateContext {
  sourceType: SourceType;
  /** Prefix that makes external ids stable for this document/source (URL, file hash, message id). */
  externalIdPrefix: string;
  course?: Candidate["course"];
  /** Title to use when a segment says "Due: …" without naming the item (e.g. page heading). */
  defaultTitle?: string | null;
  sourceUrl?: string | null;
  sourceLabel?: string;
  evidenceAt?: string | null;
  /** document = syllabus/web page; message = email/announcement (intent-aware). */
  mode: "document" | "message";
  /** Intent of the whole message (message mode). */
  intent?: Intent;
  /** A forum post can cancel one item and extend another: read the intent of each item on its own. */
  perItemIntent?: boolean;
  evidenceLocationBase?: Record<string, unknown>;
}

/** Words that make an item optional work: "Optional extra credit due …". */
const MEETING_OFFSET = /\b(?:\d+|one|two|an?|half an?)\s+(?:minutes?|hours?|days?|weeks?)\s+(?:before|after)\s+(?:(?:the|your|our|their|each|next|following|scheduled|first|last|start of|end of)\s+)*(?:lab(?:oratory)?|class|section|lecture|meeting|tutorial)\b/i;
const CONDITION = /\b(?:only if|if (?:you|a student|students?) (?:miss(?:ed)?|choose|chose|opt(?:ed)?|need|qualify|are eligible|did not|didn't))\b/i;
const MAKEUP = /\b(?:make[- ]?up|retake)\b/i;
const OPTIONAL_WORK = /\b(optional|not required|extra[- ]credit|bonus)\b/i;
// Title keywords: matches "Homework 1: Shell", "HW3", "Assignment 08", "Final Project", "Midterm 2"…
const TITLE_CORE =
  "(?:(?:mid-?\\s?term|final)\\s+assessment|final\\s+(?:exam(?:ination)?|project|paper|report|presentation)|mid-?\\s?term\\s+(?:project|paper|report|presentation|essay)|mid-?\\s?term(?:\\s+\\d+)?(?:\\s+exam)?|homework|hw|(?:pa|ps|mp|pset|ma)(?=\\s*#?\\d)|problem\\s+set|pset|(?:programming|participation)\\s+assignment|assignment|assn|lab(?:oratory)?(?:\\s+(?:report|write-?up))?|quiz|exam(?:ination)?|test|project(?:\\s+(?:proposal|milestone|checkpoint|report))?|milestone|checkpoint|presentation|paper|essay|report|proposal|reading(?:\\s+(?:response|quiz|reflection))?|discussion\\s+(?:post|assignment|board|response|worksheet)|worksheet|reflection|final(?![a-z]))";
const TITLE_RE = new RegExp(
  `\\b(?:(?:weekly|in-class|take-home|online|written|group|individual)\\s+)?${TITLE_CORE}s?(?![a-z])(?:\\s*#?\\s*0*\\d{1,3}[a-z]?\\b)?(?:\\s*[:\\-–]\\s*(?!\\s*(?:due|deadline|tbd|tba|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|week|wk|in-class|in class|on|at|by)[a-z]*\\b)[A-Za-z][^,;.()\\n|]{1,60})?`,
  "gi",
);
/** A table cell that is only a time or a time range: "7:00pm- 10:00pm", "3PM-4:50PM", "11:59 pm". */
const CLOCK_24H = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;
const TIME_CELL = /^\W*\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:[-–—]|to)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|^\W*\d{1,2}(?::\d{2})?\s*(?:am|pm)\W*$/i;
function isTimeCell(cell: string) {
  const text = cell.trim();
  return TIME_CELL.test(text) || CLOCK_24H.test(text);
}
const DEADLINE_WORDS = /\b(due|deadline|submit|submission|turn(?:ed)?\s+in|hand\s+in|exam|midterm|final|quiz|test|presentation|deliverable|by\s+\d|closes|until)\b/i;
const CHANGE_WORDS = /\b(extended|extension|postponed|pushed|moved|rescheduled|delayed|cancel(?:l)?ed|changed)\b/i;
const NON_DEADLINE = /\b(office\s+hours?|lecture\s+\d|no\s+class|holiday|class\s+(?:meets|cancelled)|section\s+meets|lecture:|textbook|recommended reading|grade\s+breakdown|weight(?:ed)?|worth\s+\d+%|% of (?:your|the) grade|percent)\b/i;
const LATE_LABEL = /(late\s+(?:due|deadline|submission|turn-?in)|hard\s+(?:due|deadline)|until|no\s+later\s+than|lock(?:s|ed)?|accepted\s+(?:until|through)|slip)\W*$/i;
const RELEASE_LABEL = /(releas(?:e|ed|es)|available|assigned|opens?|posted|out(?:\s+on)?|start(?:s)?)\W*$/i;
const DUE_LABEL = /(due|deadline|by|submit(?:ted)?|turn\s+in|closes|on)\W*$/i;
const CHANGE_FROM_TO = /\bfrom\s+(.{3,60}?)\s+to\s+(.{3,60}?)(?:[.;!]|$)/i;
const CHANGE_TO = /\b(?:extended|postponed|pushed(?:\s+back)?|moved|rescheduled|delayed|changed|shifted|now\s+due|new\s+(?:due\s+)?date(?:\s+is)?|will\s+now\s+be\s+due|is\s+now)\b[^.;!]{0,30}?\b(?:to|until|till|on|:)?\s*(.{3,80}?)(?:[.;!]|$)/i;

export function detectIntent(text: string): Intent {
  const t = text.toLowerCase();
  if (/\b(successfully submitted|submission (received|receipt|confirmation)|you (have )?submitted|your submission (was|has been) (received|recorded)|thank you for submitting)\b/.test(t)) return "submission";
  if (/\b(cancel(?:l)?ed|cancel(?:l)?ing|will not (?:be )?(?:have|hold|held)|no longer (?:be )?(?:due|required|have|happening)|has been removed|is removed|there will be no|won'?t be (?:a|any|having))\b/.test(t)) return "cancellation";
  if (/\b(extend(?:ed)?|extension|postpone(?:d)?|push(?:ed)? back|moved? (?:to|from)|reschedul(?:ed|ing)|delay(?:ed)?|new (?:due )?date|now due|deadline (?:has been |is )?(?:changed|updated|moved)|due date (?:has )?changed|changed to|due date changed)\b/.test(t)) return "extension";
  if (/\b(released|now available|has been posted|is posted|new assignment|assignment created|is out\b|has been created|been released)\b/.test(t)) return "new";
  if (/\b(reminder|don'?t forget|do not forget|is due (?:soon|tomorrow|tonight|this)|due in \d|upcoming)\b/.test(t)) return "reminder";
  return "info";
}

function hash(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 12);
}

/** Split long text into extraction segments (sentences / clauses), keeping offsets small. */
function segmentsOf(text: string): string[] {
  // Split into sentences/clauses, but never inside parentheses: "Midterm assessment (45 minutes; Nov 3-8)".
  const t = text.replace(/\s+/g, " ");
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    if (depth > 0) continue;
    const rest = t.slice(i);
    const m = /^(?:(?<=[.!?])\s+(?=[A-Z0-9*])|;\s+|\s+\|\s+|\s+•\s+)/.exec(rest);
    const sentenceEnd = /[.!?]/.test(t[i - 1] ?? "") && /^\s+[A-Z0-9*]/.test(rest);
    const sep = /^(;\s+|\s+\|\s+|\s+•\s+)/.exec(rest)?.[0] ?? (sentenceEnd ? /^\s+/.exec(rest)![0] : null);
    void m;
    if (sep) {
      out.push(t.slice(start, i));
      start = i + sep.length;
      i = start - 1;
    }
  }
  out.push(t.slice(start));
  return out.map((s) => s.trim()).filter((s) => s.length >= 3);
}

interface TitleHit {
  title: string;
  index: number;
  raw: string;
  /** Unnumbered, non-major, lower-case or determiner-led mention ("a Python project", "this assignment"). */
  weak: boolean;
}

const MAJOR_TITLE = /final\s+(exam|examination|project|paper|report|presentation)|mid-?\s?term|proposal|milestone|presentation|capstone/i;

function findTitles(text: string): TitleHit[] {
  const hits: TitleHit[] = [];
  TITLE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TITLE_RE.exec(text))) {
    let raw = m[0];
    // Trim trailing words that belong to the sentence, not the title.
    raw = raw.replace(/\s+(?:is|are|will|was|has|have|due|on|by|at|from|for|in|the)\b.*$/i, "");
    const afterHit = text.slice(m.index + m[0].length, m.index + m[0].length + 20);
    if (/^\s+(review|tutoring|prep|practice|solutions?|study\s+guide|office\s+hours?|management|planning|overview|introduction|intro|guidelines?|rubric|tips|ideas|examples?|resources?|instructions|logistics|policy|policies|grading|template)\b/i.test(afterHit) || /\b(practice|sample|mock|past)\s+$/i.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    // "Project 2 Checkpoint", "Paper 1 Proposal": the sub-item word after the number is part of the title.
    // …and so are ranges with what they're for: "Assignment 2-4 resubmissions" is not Assignment 2.
    const tail = text.slice(m.index + m[0].length).match(/^(\s*[-–]\s*\d{1,3})?\s+(checkpoint|milestone|proposal|report|draft|write-?up|presentation|resubmissions?|revisions?|regrades?|corrections?)\b/i);
    // "Q1 Project report checkpoint": a checkpoint, milestone or draft word right after a title belongs to it.
    if (tail && (/\d\s*$/.test(raw) || (!tail[1] && /^(checkpoint|milestone|draft)$/i.test(tail[2])))) raw = `${raw}${(tail[1] ?? "").replace(/\s+/g, "")} ${tail[2]}`;
    const compound = text.slice(m.index + m[0].length).match(/^\s+((?:quiz|exam|test)\s+(?:make[- ]?up|retake))\b/i);
    const makeup = text.slice(0, m.index).match(/\b(make[- ]?up|retake)\s+$/i);
    if (compound) {
      raw += compound[0];
      TITLE_RE.lastIndex += compound[0].length;
    } else if (makeup) raw = makeup[0] + raw;
    let title = cleanTitle(raw).replace(/^(midterm\s+\d+)\s+exam$/i, "$1");
    if (/^final$/i.test(title)) {
      // "Final Submission", "final draft", "final version" are not the final exam.
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 24);
      if (/^\s*(submission|draft|version|deliverable|write-?up|code|notebook|grades?|review|projects?|papers?|reports?)\b/i.test(after)) continue;
      title = "Final Exam";
    }
    if (/^(test|report|reading|paper|proposal|worksheet|reflection)$/i.test(title) && !/\bdue\b/i.test(text)) continue;
    if (title.length < 2) continue;
    const before = text.slice(Math.max(0, m.index - 30), m.index);
    const generic = !/\d/.test(raw) && !MAJOR_TITLE.test(raw);
    const capitalized = /^[A-Z]/.test(raw.trim());
    const determiner = /\b(a|an|this|that|the|your|each|every|our|my|their|its|any|first|next|last|previous|same|python|new)\s+$/i.test(before);
    // A lower-case mention inside a sentence ("…, p-value, midterm exam scores") is prose, not an item label.
    const midSentenceLower = !capitalized && m.index > 0;
    hits.push({ title: titleCase(title), index: m.index, raw: m[0], weak: (generic && (!capitalized || determiner)) || midSentenceLower });
  }
  // Remove hits fully contained in a previous one.
  return hits.filter((h, i) => !hits.some((o, j) => j !== i && o.index <= h.index && o.index + o.raw.length >= h.index + h.raw.length && o.raw.length > h.raw.length));
}

/**
 * One line that names the same item twice — a calendar tag plus the full name ("QUIZ 1 Quiz 1 covers…",
 * "HW 7 due Homework 7 - NO SLIP DAY", "EXAM Midterm Exam") — is one item. Keep the more descriptive
 * name for bare tags, the first one otherwise.
 */
function dropRepeatedTitles(hits: TitleHit[]): TitleHit[] {
  const out: TitleHit[] = [];
  for (const h of hits) {
    const prev = out[out.length - 1];
    if (prev) {
      const sameFamily = typeFamily(inferType(prev.title)) === typeFamily(inferType(h.title)) || (/^exam$/i.test(prev.title) && EXAM_TYPES.includes(inferType(h.title)));
      const pn = extractNumber(prev.title);
      const hn = extractNumber(h.title);
      // "The Q1 Project report checkpoint (Report and Code)": the bare "Report" is part of the item just named.
      if (!hn && out.some((o) => normalizeTitle(o.title).split(" ").length > 1 && ` ${normalizeTitle(o.title)} `.includes(` ${normalizeTitle(h.title)} `))) continue;
      if (sameFamily && (pn === hn || !pn)) {
        // A bare upper-case tag ("EXAM", "QUIZ") gives way to the real name that follows it.
        if (!pn && /^[A-Z]{2,6}$/.test(prev.raw.trim())) out[out.length - 1] = { ...h, index: prev.index };
        continue;
      }
    }
    out.push(h);
  }
  return out;
}

function titleCase(s: string): string {
  return s
    .split(" ")
    .map((w) => {
      if (/^(hw|pa|ps)\d*$/i.test(w)) return w.toUpperCase();
      if (/^[a-z]/.test(w) && !/^(of|and|the|for|to|in|on|a|an)$/.test(w)) return w[0].toUpperCase() + w.slice(1);
      return w;
    })
    .join(" ")
    .replace(/^(\w)/, (c) => c.toUpperCase());
}

type Label = "due" | "late" | "release" | "none";

function labelDate(segment: string, d: FoundDate): Label {
  const before = segment.slice(Math.max(0, d.index - 32), d.index);
  if (LATE_LABEL.test(before)) return "late";
  if (RELEASE_LABEL.test(before)) return "release";
  if (DUE_LABEL.test(before)) return "due";
  return "none";
}

interface Resolved {
  dueAt: DateTime | null;
  startAt: DateTime | null;
  endAt: DateTime | null;
  lateDueAt: DateTime | null;
  /** The late deadline has a date but no stated time. */
  lateAllDay?: boolean;
  releaseAt: DateTime | null;
  allDay: boolean;
  status: DateStatus;
  dateText: string | null;
  confidence: number;
  warnings: string[];
  previousDueAt?: DateTime | null;
  inheritTime?: boolean;
  rowEvidence?: string;
}

function resolveDates(
  segment: string,
  type: TaskType,
  ctx: ExtractContext,
  inherited: { week: number | null; rowDate: FoundDate | null; dueCell?: string; dueColumn?: boolean; titleIndex?: number },
): Resolved | null {
  const isExam = EXAM_TYPES.includes(type) && type !== "quiz" ? true : type === "quiz" && /\bexam|in-class|in class\b/i.test(segment);
  const warnings: string[] = [];
  const offset = MEETING_OFFSET.exec(segment) ?? MEETING_OFFSET.exec(inherited.dueCell ?? "");
  if (offset) {
    return {
      dueAt: null, startAt: null, endAt: null, lateDueAt: null, releaseAt: null, allDay: true,
      status: "tbd", dateText: offset[0], confidence: 0.45, rowEvidence: inherited.dueCell,
      warnings: ["The deadline depends on your section’s meeting time."],
    };
  }
  const pending = pendingDeadline(segment);
  const pendingCell = inherited.dueCell ? pendingDeadline(inherited.dueCell) : null;
  const pendingDate = pending === "date" || pendingCell === "date";
  const pendingTime = pending === "time" || pendingCell === "time";
  // A release or former deadline cannot supply a day explicitly left open. Keep week windows below.
  const dates = pendingDate ? [] : findDates(segment, ctx);
  const resolve = (date: FoundDate) => baseFromDate(pendingTime ? { ...date, hasTime: false, hasEndTime: false } : date, isExam, warnings);

  // Message-mode changes: "from Friday to Sunday", "extended to Sunday at 11:59pm".
  if (!pendingDate && ctx.mode === "message" && (ctx.intent === "extension" || ctx.intent === "change")) {
    const ft = segment.match(CHANGE_FROM_TO);
    if (ft) {
      const fromD = findDates(ft[1], ctx)[0];
      const toD = findDates(ft[2], ctx)[0];
      if (toD) {
        const r = resolve(toD);
        r.previousDueAt = fromD ? fromD.at : null;
        r.inheritTime = !toD.hasTime && !pendingTime;
        r.confidence = toD.relative ? 0.75 : 0.85;
        return r;
      }
    }
    const ct = segment.match(CHANGE_TO);
    if (ct) {
      const toD = findDates(ct[1], ctx)[0];
      if (toD) {
        const r = resolve(toD);
        r.inheritTime = !toD.hasTime && !pendingTime;
        r.confidence = toD.relative ? 0.75 : 0.85;
        return r;
      }
    }
  }

  const weekRefsEarly = findWeekRefs(segment);
  if (weekRefsEarly.some((w) => w.weekday !== null)) {
    // "Friday of Week 3": the weekday belongs to the week reference, not to "this Friday".
    const covered = (d: FoundDate) => weekRefsEarly.some((w) => d.index < w.index + w.text.length && d.index + d.text.length > w.index);
    for (let i = dates.length - 1; i >= 0; i--) if (covered(dates[i]) && dates[i].relative) dates.splice(i, 1);
  }
  if (dates.length > 0) {
    let due: FoundDate | undefined;
    let late: FoundDate | undefined;
    let release: FoundDate | undefined;
    const unlabeled: FoundDate[] = [];
    for (const d of dates) {
      const l = labelDate(segment, d);
      if (l === "late" && !late) late = d;
      else if (l === "release" && !release) release = d;
      else if (l === "due" && !due) due = d;
      else unlabeled.push(d);
    }
    if (due && !due.dayCertain) {
      // "Tuesday, December 2nd at 11:59PM (Note: Due on a Tuesday because of …)": a bare weekday in a
      // remark doesn't outrank an explicit calendar date in the same sentence.
      const explicit = unlabeled.find((d) => d.dayCertain);
      if (explicit) {
        unlabeled.splice(unlabeled.indexOf(explicit), 1, due);
        due = explicit;
      }
    }
    if (!due) {
      // Prefer the first unlabeled date that comes after the item's title ("Oct 20 - Shell - HW1 (Oct 20, 11:59 PM)").
      const ti = inherited.titleIndex ?? 0;
      const afterTitle = unlabeled.findIndex((d) => d.index >= ti);
      due = afterTitle >= 0 ? unlabeled.splice(afterTitle, 1)[0] : unlabeled.shift();
    }
    if (!due && release && !late) {
      // Only a release date was found — that's not a deadline.
      return null;
    }
    if (!due && late) {
      due = late;
      late = undefined;
    }
    if (!due) return null;
    const r = resolve(due);
    if (late) {
      r.lateDueAt = late.hasTime ? late.at : endOfDayLocal(late.at);
      r.lateAllDay = !late.hasTime;
    }
    if (release) r.releaseAt = release.hasTime ? release.at : release.at.startOf("day");
    for (const d of dates) warnings.push(...d.warnings);
    return r;
  }

  // Week references: "Week 5", "Friday of Week 5".
  const current = pendingDate ? segment.split(/\b(?:was|from|formerly|previously|originally)\b/i)[0] : segment;
  const weekRefs = findWeekRefs(current);
  const week = weekRefs[0]?.week ?? null;
  const weekday = pendingDate ? null : weekRefs[0]?.weekday ?? null;
  if (week !== null && weekday !== null) {
    const d = weekdayInWeek(week, weekday, ctx);
    if (d) {
      return {
        dueAt: isExam ? d.startOf("day") : d,
        startAt: null,
        endAt: null,
        lateDueAt: null,
        releaseAt: null,
        allDay: true,
        status: "derived",
        dateText: weekRefs[0].text,
        confidence: 0.6,
        warnings: [`Date derived from “${weekRefs[0].text}” using the term calendar; time not stated.`],
      };
    }
  }
  if (week !== null) {
    const w = weekWindow(week, ctx);
    return {
      dueAt: null,
      startAt: w?.start ?? null,
      endAt: w?.end ?? null,
      lateDueAt: null,
      releaseAt: null,
      allDay: true,
      status: "week_only",
      dateText: weekRefs[0].text,
      // The window is the term calendar's, like a derived day; without one there's nothing to show.
      confidence: w ? 0.8 : 0.45,
      warnings: [w ? `Only “${weekRefs[0].text}” is given.` : `Only “${weekRefs[0].text}” is given and no term calendar is set.`],
    };
  }
  if (mentionsFinalsWeek(current)) {
    const w = finalsWindow(ctx);
    return {
      dueAt: null,
      startAt: w?.start ?? null,
      endAt: w?.end ?? null,
      lateDueAt: null,
      releaseAt: null,
      allDay: true,
      status: "week_only",
      dateText: "Finals week",
      confidence: w ? 0.8 : 0.45,
      warnings: ["Only “finals week” is given."],
    };
  }
  if (pendingDate || (pendingTime && !inherited.rowDate)) {
    return {
      dueAt: null,
      startAt: null,
      endAt: null,
      lateDueAt: null,
      releaseAt: null,
      allDay: true,
      status: "tbd",
      dateText: "TBD",
      confidence: 0.5,
      warnings: ["Date marked TBD/TBA in the source."],
      rowEvidence: pendingCell ? inherited.dueCell : undefined,
    };
  }
  // Inherited table-row date or week context.
  if (inherited.rowDate) {
    const r = resolve(inherited.rowDate);
    r.confidence -= 0.1;
    r.warnings.push("Date taken from the schedule row.");
    r.rowEvidence = inherited.dueCell ?? inherited.rowDate.text;
    return r;
  }
  if (inherited.dueCell !== undefined) {
    // Keep the uncertainty the deadline column gives, even when the row has a release or lecture date.
    const stated = inherited.dueCell;
    if (mentionsFinalsWeek(stated) || findWeekRefs(stated).length) {
      const weekDate = resolveDates(stated, type, ctx, { week: null, rowDate: null });
      if (weekDate) return { ...weekDate, rowEvidence: stated };
    }
    return {
      dueAt: null, startAt: null, endAt: null, lateDueAt: null, releaseAt: null, allDay: true,
      rowEvidence: stated, status: "tbd", dateText: null, confidence: 0.45, warnings: ["No deadline could be read from the due-date column."],
    };
  }
  if (inherited.week !== null && (DEADLINE_WORDS.test(segment) || inherited.dueColumn)) {
    const w = weekWindow(inherited.week, ctx);
    return {
      dueAt: null,
      startAt: w?.start ?? null,
      endAt: w?.end ?? null,
      lateDueAt: null,
      releaseAt: null,
      allDay: true,
      status: "week_only",
      dateText: `Week ${inherited.week}`,
      confidence: w ? 0.8 : 0.45,
      warnings: [`Listed under Week ${inherited.week} without a specific date.`],
    };
  }
  return null;
}

function baseFromDate(d: FoundDate, isExam: boolean, warnings: string[]): Resolved {
  const multiDay = d.end && d.end.startOf("day") > d.at.startOf("day");
  // A date the source writes is as sure without a time as with one: the missing time shows as "no time given".
  let confidence = 0.9;
  if (d.relative) confidence = d.ambiguous ? 0.55 : 0.65;
  if (!d.yearCertain && d.warnings.some((w) => w.includes("outside"))) confidence -= 0.15;
  if (isExam && multiDay) {
    return {
      dueAt: null,
      startAt: d.at.startOf("day"),
      endAt: d.end!,
      lateDueAt: null,
      releaseAt: null,
      allDay: true,
      status: "week_only",
      dateText: d.text,
      confidence,
      warnings: [...warnings, `Exam listed for ${d.text}; the day isn't given.`],
    };
  }
  if (isExam) {
    return {
      dueAt: d.hasTime ? d.at : d.at.startOf("day"),
      startAt: d.hasTime ? d.at : null,
      endAt: d.end && d.hasEndTime ? d.end : null,
      lateDueAt: null,
      releaseAt: null,
      allDay: !d.hasTime,
      status: d.relative ? "derived" : d.hasTime ? "confirmed" : "time_assumed",
      dateText: d.hasTime ? null : "Time not specified",
      confidence,
      warnings: [...warnings, ...(d.hasTime ? [] : ["Exam time not stated."])],
    };
  }
  if (multiDay) {
    return {
      dueAt: d.end!.hour === 23 && d.end!.minute === 59 ? d.end! : d.end!,
      startAt: d.at.startOf("day"),
      endAt: d.end!,
      lateDueAt: null,
      releaseAt: null,
      allDay: !d.hasEndTime,
      status: d.hasEndTime ? "confirmed" : "time_assumed",
      dateText: d.text,
      confidence: confidence - 0.05,
      warnings: [...warnings, `Window ${d.text}: due at the end of the window.`],
    };
  }
  return {
    dueAt: d.hasTime ? d.at : endOfDayLocal(d.at),
    startAt: null,
    endAt: null,
    lateDueAt: null,
    releaseAt: null,
    allDay: !d.hasTime,
    status: d.relative ? "derived" : d.hasTime ? "confirmed" : "time_assumed",
    dateText: d.hasTime ? null : "Time not specified",
    confidence,
    warnings: [...warnings, ...(d.hasTime ? [] : ["No time given — shown as due end of day."])],
  };
}

interface TableColumns {
  week?: number;
  date?: number;
  deadline?: number;
  bareDue?: number;
  dueTime?: number;
  notes?: number;
  ignored: Set<number>;
  due: number[];
}

function analyzeHeader(header: string[]): TableColumns {
  const cols: TableColumns = { due: [], ignored: new Set() };
  header.forEach((h, i) => {
    const t = h.trim().toLowerCase().replace(/\s*\([^()]*\)\s*$/, "").trim();
    if (/^(?:(?:date|time)\s+)?(?:releas(?:e|ed)|assigned|posted|available|opens?|opening|late(?:\s+(?:due|submission))?)(?:\s+(?:date|day|time|deadline|on|at|from|until))*$/.test(t)) {
      cols.ignored.add(i);
      return;
    }
    if (/^(?:notes?|remarks?|comments?)$/.test(t)) cols.notes = i;
    if (/^(?:due time|time due|deadline time)$/.test(t)) cols.dueTime = i;
    else if (/^(?:(?:assignment|homework|project)\s+)?(?:due date|date due|submission date|submission deadline|deadline date|due by)$/.test(t)) cols.deadline = i;
    else if (/^(?:due|deadline)$/.test(t)) cols.bareDue = i;
    else if (/^\s*(week|wk)\b/.test(t)) cols.week = i;
    else if (/\b(date|day)\b/.test(t) && cols.date === undefined) cols.date = i;
    if (/\b(due|deadlines?|assignments?|homework|hw|deliverables?|assessments?|quiz(?:zes)?|exams?|projects?|labs?|what'?s due|work)\b/.test(t)) cols.due.push(i);
  });
  return cols;
}

/** Extract candidates from document blocks. */
export function extractDeadlines(blocks: TextBlock[], ctx: ExtractContext): { candidates: Candidate[]; warnings: string[] } {
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  let weekCtx: number | null = null;
  const docCourseCodes = ctx.course?.code ? [] : findCourseCodes(blocks.slice(0, 30).map((b) => b.text).join(" "));
  const course = ctx.course ?? (docCourseCodes[0] ? { code: docCourseCodes[0] } : null);
  // Facts stated once for the whole document: recurring series, class meetings, course-wide due times.
  const docFacts = ctx.mode === "document" ? findSeries(blocks, ctx) : { series: [] as SeriesInfo[], meetings: [], policies: [] as PolicyInfo[] };
  const abbreviations = abbreviationsOf(blocks);
  const seriesFamilies = new Set(docFacts.series.map((x) => typeFamily(x.type)));

  // The item a section heading names ("### Lab 8", "Final Project Released!"): following lines that say
  // "Was due Monday, Nov 24 at 11:59 PM" or "Checkpoint 1: Thursday…" belong to it.
  let section: { title: string; level: number } | null = null;
  let dayCtx: FoundDate | null = null;
  // "No homework this week" under a week's heading or row, "… every Tuesday, except Week 5".
  const skipStatements: SkipStatement[] = [];
  let skips: Exclusion[] = [];
  const SUB_ITEM = /^(checkpoint|milestone|part|phase|proposal|report|draft|write-?up|presentation|submission|final submission|demo)\b/i;

  const emit = (segment: string, block: TextBlock, inheritedRow: FoundDate | null, dueColumn = false, dayHeader = false, column?: string, dueCell?: string, rowQualifier?: string) => {
    if (/\b\d+\s+(?:hours?|days?)\s+(?:after|before)\s+(?:the\s+)?(?:due date|deadline)[.!]?$/i.test(segment)) return;
    if (/\bsection:\s*problem set\s+\d+,?\s+questions?\s+\d/i.test(segment) && !/\b(?:due|submit)\b/i.test(segment)) return;
    if (/^\s*(?:midterm(?:\s+\d+)?(?:\s+exam)?|final\s+exam)\s+review\s*:/i.test(segment)) return;
    // "PA 1", "MA 4": spelled out when the document or the column heading defines the abbreviation.
    let titles = dropRepeatedTitles(findTitles(segment)).map((t) => ({ ...t, title: expandTitleAbbreviation(t.title, abbreviations, column) }));
    const condition = CONDITION.exec(segment);
    if (condition?.index === 0 && segment.includes(",")) {
      // In "If you miss Quiz 3, take the makeup exam", Quiz 3 is the condition.
      titles = titles.filter(t => t.index > segment.indexOf(","));
    }
    const compactId = !titles.length && column && /\b(?:projects?|assignments?|homework|deliverables?|due)\b/i.test(column)
      ? segment.match(/^([A-Z]{1,4}\d+(?:[A-Z]{1,4}\d+)+(?:\s+[A-Z]{1,4}\s*\d+)?)\s*(?=$|[(:]|\bdue\b)/) : null;
    if (compactId) titles.push({ title: compactId[1], raw: compactId[1], index: 0, weak: false });
    /** `at`: where the title starts in the whole segment. */
    const parts: Array<{ title: string | null; text: string; titleIndex: number; at: number; weak?: boolean }> = [];
    if (section && block.kind !== "heading" && block.kind !== "table_row") {
      // Qualify sub-items with their section: "Checkpoint 1" under "Final Project" → "Final Project: Checkpoint 1".
      const sec = section;
      titles = titles.map((t) => (SUB_ITEM.test(t.title) && !normalizeTitle(t.title).includes(normalizeTitle(sec.title)) ? { ...t, title: `${sec.title}: ${t.title}`, weak: false } : t));
      if (titles.length === 0 && /\b(due|deadline|submit|submission)\b|^(?:checkpoint|milestone|part|phase|demo)\s*\d*:/i.test(segment) && findDates(segment, ctx).length) {
        const label = segment.match(/^([A-Z][A-Za-z0-9 ]{2,30}):/)?.[1];
        titles = [{ title: label && !/^(due|deadline|date|when)$/i.test(label) ? `${sec.title}: ${label}` : sec.title, index: 0, raw: "", weak: false }];
      }
    }
    if (titles.length > 1) {
      for (let i = 0; i < titles.length; i++) {
        const start = titles[i].index;
        const end = i + 1 < titles.length ? titles[i + 1].index : segment.length;
        parts.push({ title: titles[i].title, text: segment.slice(start, end), titleIndex: 0, at: start, weak: titles[i].weak });
      }
      // dates before the first title apply to all parts (e.g. "Oct 6: HW1, Quiz 1")
      const prefix = segment.slice(0, titles[0].index);
      if (prefix.trim() && findDates(prefix, ctx).length && !inheritedRow) {
        inheritedRow = findDates(prefix, ctx)[0];
      }
    } else if (titles.length === 1) {
      parts.push({ title: titles[0].title, text: segment, titleIndex: titles[0].index, at: titles[0].index, weak: titles[0].weak });
    } else if (ctx.defaultTitle && /\b(due|deadline|submit)\b/i.test(segment)) {
      parts.push({ title: ctx.defaultTitle, text: segment, titleIndex: 0, at: 0 });
    } else {
      return;
    }
    for (const part of parts) {
      if (!part.title) continue;
      // A single forum post can cancel a quiz and extend a different assignment.
      const perItem = ctx.sourceType === "class_post" || !!ctx.perItemIntent;
      const itemContext = perItem ? { ...ctx, intent: detectIntent(part.text) } : ctx;
      const changeMsgCtx = ctx.mode === "message" && itemContext.intent !== undefined && ["extension", "change", "cancellation"].includes(itemContext.intent);
      if (NON_DEADLINE.test(part.text) && !DEADLINE_WORDS.test(part.text) && !(changeMsgCtx && CHANGE_WORDS.test(part.text)) && !dueColumn) continue;
      if (/\blecture\b/i.test(part.title)) continue;
      // "No homework" in a week's row or under its heading is a week without one, not an item.
      if (ctx.mode === "document" && negatedAt(segment, part.at)) continue;
      const type = compactId ? (/project/i.test(column!) ? "project" : "assignment")
        : inferType(part.title) === "other" ? inferType(part.text) : inferType(part.title);
      const intentful = ctx.mode === "message" && itemContext.intent === "cancellation";
      // In tables the row date applies; otherwise a date must appear in this part (or the whole segment when single).
      // Under a day line ("Fri Oct 10"), only an item that *starts* the line takes that day ("HW 1 due …",
      // "QUIZ 1 Quiz 1 covers…"); a topic list that merely mentions "midterm exam scores" does not.
      const row = dayHeader ? (part.titleIndex <= 12 || /\b(due|deadline)\b/i.test(part.text) ? inheritedRow : null) : inheritedRow;
      const fromPart = resolveDates(part.text, type, itemContext, { week: weekCtx, rowDate: row, dueCell, dueColumn, titleIndex: part.titleIndex });
      const resolved = fromPart ?? (parts.length === 1 || perItem ? null : resolveDates(segment, type, itemContext, { week: weekCtx, rowDate: row, dueCell, dueColumn }));
      const evidenceText = fromPart || parts.length === 1 ? part.text : segment;
      if (part.weak && !dueColumn && !intentful) {
        // Prose mentions ("now you're working on a Python project…") are not deadlines unless the
        // sentence explicitly states one.
        const explicit = findDates(part.text, ctx).some((d) => d.dayCertain);
        const isExamType = EXAM_TYPES.includes(type);
        // "Submit your Q1 project … (By 11.59pm, Friday, Dec 4th)": an instruction to hand something in is a
        // deadline when it gives a date ("Turn in worksheets, homeworks and projects on Canvas" gives none).
        const dueWord = /\b(due|deadline)\b/i.test(part.text);
        const submitWithDate = explicit && /^\W*(submit|turn\s+in|hand\s+in)\b/i.test(segment);
        const single = isExamType ? explicit : (dueWord && (explicit || (resolved && resolved.status !== "derived"))) || submitWithDate;
        if (!single && !(dueWord && findRecurrence(part.text))) continue;
      }
      if (!resolved && !intentful) {
        // Recurrence: "Reading responses due every Sunday at 11:59pm".
        const rec = findRecurrence(part.text);
        if (rec && !seriesFamilies.has(typeFamily(type))) recurring.push([part.title, type, rowQualifier ? part.text + " | " + rowQualifier : part.text, block, rec]);
        continue;
      }
      // Avoid treating a document's recurrence sentence as a single due date.
      const rec = findRecurrence(part.text);
      if (rec && resolved && resolved.status === "derived" && ctx.mode === "document") {
        if (!seriesFamilies.has(typeFamily(type))) recurring.push([part.title, type, rowQualifier ? part.text + " | " + rowQualifier : part.text, block, rec]);
        continue;
      }
      const norm = normalizeTitle(part.title);
      const count = (seen.get(norm) ?? 0) + 1;
      seen.set(norm, count);
      let confidence = resolved?.confidence ?? 0.6;
      if (!extractNumber(part.title) && !/final|midterm|project/i.test(part.title)) confidence -= 0.05;
      if (part.title === ctx.defaultTitle) confidence -= 0.05;
      const changeMsg = ctx.mode === "message" && (itemContext.intent === "extension" || itemContext.intent === "change" || itemContext.intent === "cancellation");
      if (!DEADLINE_WORDS.test(part.text) && !EXAM_TYPES.includes(type) && !changeMsg && !dueColumn) confidence -= 0.1;
      if (count > 1) confidence -= 0.1;
      const rowEvidence = block.kind === "table_row" ? resolved?.rowEvidence : undefined;
      const evidence = [evidenceText.trim(), rowEvidence, rowQualifier].filter(Boolean).join(" | ").slice(0, 400);
      const optional = OPTIONAL_WORK.test(part.text) || OPTIONAL_WORK.test(rowQualifier ?? "");
      const conditional = !optional && (CONDITION.test(part.text) || MAKEUP.test(part.title) || CONDITION.test(rowQualifier ?? ""));
      const conditionText = conditional ? (rowQualifier ?? (condition?.index === 0 ? segment.split(",")[0] : part.text)).slice(0, 300) : null;
      candidates.push({
        sourceType: ctx.sourceType,
        externalId: `${ctx.externalIdPrefix}:${norm}${count > 1 ? `#${count}` : ""}`,
        course: course ?? undefined,
        title: part.title,
        type,
        number: extractNumber(part.title),
        dueAt: toIso(resolved?.dueAt),
        startAt: toIso(resolved?.startAt),
        endAt: toIso(resolved?.endAt),
        lateDueAt: toIso(resolved?.lateDueAt),
        ...(resolved?.lateAllDay && { lateAllDay: true }),
        releaseAt: toIso(resolved?.releaseAt),
        allDay: resolved?.allDay ?? true,
        timezone: ctx.timezone,
        dateStatus: resolved?.status ?? "tbd",
        dateText: resolved?.dateText ?? null,
        previousDueAt: toIso(resolved?.previousDueAt ?? null),
        inheritTime: resolved?.inheritTime,
        // A document can call one of its items off ("Project 2 (due Nov 13) is cancelled."): that is news
        // about the item, not a deadline.
        intent: ctx.mode === "message" ? itemContext.intent : cancelledAt(part.text, part.titleIndex) ? "cancellation" : undefined,
        evidence,
        evidenceLocation: { ...(ctx.evidenceLocationBase ?? {}), ...(block.page ? { page: block.page } : {}) },
        evidenceAt: ctx.evidenceAt ?? null,
        sourceUrl: ctx.sourceUrl ?? null,
        sourceLabel: ctx.sourceLabel,
        confidence: Math.max(0.1, Math.min(0.97, Number(confidence.toFixed(2)))),
        // Work its own line calls optional is the student's call, as a series' is. Review says why it's there,
        // as it does for a reading's optional item.
        warnings: [...(optional ? ["Optional."] : conditional ? ["Only applies in some cases."] : []), ...(resolved?.warnings ?? [])],
        ...(optional && { requirement: "optional" as const }),
        ...(conditional && { requirement: "conditional" as const, condition: conditionText }),
        extractor: "rules",
      });
    }
  };

  /** "Reading responses due every Sunday at 11:59pm": read once the document's skips are known. */
  const recurring: Array<[string, TaskType, string, TextBlock, ReturnType<typeof findRecurrence> & object]> = [];
  const emitRecurring = (title: string, type: TaskType, text: string, block: TextBlock, rec: ReturnType<typeof findRecurrence> & object) => {
    const base = titleCase(title.replace(/s$/i, ""));
    const seriesKey = `${normalizeTitle(base)}:weekly:${rec.weekday}`;
    if (candidates.some((c) => c.seriesKey === seriesKey)) return;
    const x = expandRecurrence(
      {
        frequency: "weekly",
        weekdays: [rec.weekday],
        time: rec.hasTime ? `${String(rec.hour).padStart(2, "0")}:${String(rec.minute).padStart(2, "0")}` : null,
        except: exceptFor(type, skips),
        // A holiday is a week like any other unless the source says otherwise: a person decides.
        holidays: "unknown",
      },
      { timezone: ctx.timezone, term: ctx.term },
    );
    const evidence = text.trim().slice(0, 400);
    const common = {
      sourceType: ctx.sourceType,
      course: course ?? undefined,
      type,
      timezone: ctx.timezone,
      evidence,
      evidenceLocation: block.page ? { page: block.page } : {},
      evidenceAt: ctx.evidenceAt ?? null,
      sourceUrl: ctx.sourceUrl ?? null,
      sourceLabel: ctx.sourceLabel,
      seriesKey,
      ...(OPTIONAL_WORK.test(text) ? { requirement: "optional" as const }
        : CONDITION.test(text) || MAKEUP.test(title) ? { requirement: "conditional" as const, condition: text.slice(0, 300) } : {}),
      extractor: "rules" as const,
    };
    if (!ctx.term || x.occurrences.length === 0) {
      candidates.push({ ...common, externalId: `${ctx.externalIdPrefix}:${seriesKey}`, title: `${base} (weekly)`, dateStatus: "tbd", dateText: rec.text, allDay: true, confidence: 0.4, warnings: ["Recurring deadline found but no term calendar is set, so instances can't be generated."] });
      return;
    }
    // A deadline rule ("due every Sunday") holds for each week of the term; a bare "every Tuesday" may be a class.
    const deadline = /\b(due|submit|turn(?:ed)?\s+in|deadline)\b/i.test(text);
    for (const o of x.occurrences) {
      candidates.push({
        ...common,
        externalId: `${ctx.externalIdPrefix}:${seriesKey}:${o.date}`,
        title: `${base} (${o.at.toFormat("LLL d")})`,
        dueAt: toIso(o.at),
        allDay: !o.hasTime,
        dateStatus: "derived",
        dateText: null,
        confidence: o.state === "holiday" ? 0.4 : deadline ? 0.8 : 0.45,
        warnings: ["Date follows the course's recurring schedule.", ...(x.endFrom === "term" ? ["The source doesn't say when this series ends."] : []), ...o.notes],
      });
    }
  };

  /** A series the document states across sentences or blocks ("8 weekly quizzes … the first quiz is on Friday, October 2"). */
  const emitSeries = (info: SeriesInfo) => {
    const hhmm = info.time ? `${String(info.time.hour).padStart(2, "0")}:${String(info.time.minute).padStart(2, "0")}` : null;
    const x = expandRecurrence(
      {
        frequency: "weekly",
        weekdays: info.weekdays,
        time: hhmm,
        durationMinutes: info.durationMinutes,
        firstDate: info.firstDate,
        firstWeek: info.firstWeek,
        count: info.count,
        numbering: info.numbered ? { template: `${info.base} {n}`, start: 1 } : null,
        except: exceptFor(info.type, skips),
        // A holiday is a week like any other unless the source says otherwise: a person decides.
        holidays: "unknown",
      },
      { timezone: ctx.timezone, term: ctx.term },
    );
    const seriesKey = info.numbered ? `${normalizeTitle(info.base)}:series` : `${normalizeTitle(info.base)}:each:${info.weekdays.join("")}`;
    const condition = info.evidence.find(line => CONDITION.test(line));
    const evidence = info.evidence.join(" · ").slice(0, 600);
    const isExam = EXAM_TYPES.includes(info.type);
    const common = {
      sourceType: ctx.sourceType,
      course: course ?? undefined,
      type: info.type,
      timezone: ctx.timezone,
      evidence,
      evidenceLocation: { ...(ctx.evidenceLocationBase ?? {}), ...(blocks[info.block]?.page ? { page: blocks[info.block].page } : {}) },
      evidenceAt: ctx.evidenceAt ?? null,
      sourceUrl: ctx.sourceUrl ?? null,
      sourceLabel: ctx.sourceLabel,
      seriesKey,
      ...(info.optional ? { requirement: "optional" as const }
        : condition ? { requirement: "conditional" as const, condition: condition.slice(0, 300) } : {}),
      extractor: "rules" as const,
    };
    if (!x.occurrences.length) {
      candidates.push({ ...common, externalId: `${ctx.externalIdPrefix}:${seriesKey}`, title: `${info.base} (weekly)`, dateStatus: "tbd", dateText: null, allDay: true, confidence: 0.4, warnings: x.issues.slice(0, 2) });
      return;
    }
    for (const o of x.occurrences) {
      const at = o.hasTime ? o.at : isExam ? o.at.startOf("day") : o.at;
      const warnings: string[] = [];
      if (o.basis === "derived") warnings.push("Date follows the course's recurring schedule.");
      if (x.endFrom === "term") warnings.push("The source doesn't say when this series ends.");
      warnings.push(...o.notes);
      candidates.push({
        ...common,
        externalId: `${ctx.externalIdPrefix}:${seriesKey}:${o.key}`,
        title: info.numbered ? `${info.base} ${o.number}` : `${info.base} (${o.at.toFormat("LLL d")})`,
        number: info.numbered ? String(o.number) : null,
        dueAt: toIso(at),
        startAt: isExam && o.hasTime ? toIso(o.at) : null,
        endAt: o.end ? toIso(o.end) : null,
        allDay: !o.hasTime,
        dateStatus: o.basis === "explicit" ? (o.hasTime ? "confirmed" : "time_assumed") : "derived",
        dateText: null,
        intent: o.state === "cancelled" ? "cancellation" : undefined,
        // A stated occurrence is as sure as any dated item, with or without a time. One computed from the rule
        // is sure too: the source's bounds, or the term's weeks when it gives none. A day on a holiday isn't.
        confidence: o.state === "holiday" ? 0.4 : o.basis === "explicit" ? 0.9 : x.resolution === "unresolved" ? 0.45 : 0.8,
        warnings,
      });
    }
  };

  let tableCols: TableColumns | null = null;
  let lastHeader: string[] | undefined;
  for (const block of blocks) {
    const text = block.text.trim();
    if (!text) continue;
    // Week context from headings / leading "Week N".
    const wk = text.match(/^\W*(?:week|wk)\.?\s*(\d{1,2})\b/i);
    if (wk && (block.kind === "heading" || block.kind === "table_row" || text.length < 80)) weekCtx = Number(wk[1]);
    else if (block.kind === "heading" && block.level && block.level <= 2) weekCtx = null;
    // Course-calendar layout: a line that is only a date ("Fri Oct 10") heads the items under it.
    if (block.kind !== "heading" && block.kind !== "table_row" && text.length <= 28) {
      const only = findDates(text, ctx);
      // Nothing but the date may be on the line ("Fri Oct 10", "Monday, Nov 3") — "Exam 02 on Saturday, Dec 06" is an item.
      const remainder = only.length === 1 ? normalizeDateText(text).replace(only[0].text, "") : "x";
      const rest = remainder.replace(/[^A-Za-z]/g, "");
      // "Wednesday, 10/14 HW7" is an item on that day, not a day line ("Th 10/8" is one).
      if (only.length === 1 && only[0].dayCertain && rest.length <= 2 && !/\d/.test(remainder)) {
        dayCtx = only[0];
        continue;
      }
    }
    if (block.kind !== "table_row" && mayStateSkip(text)) skipStatements.push({ text, short: block.kind === "heading" || text.length < 100, week: weekCtx, date: dayCtx });
    if (block.kind === "heading") {
      dayCtx = null;
      const level = block.level ?? 6;
      const named = findTitles(text).find((t) => !t.weak);
      if (named && !/\blecture\b/i.test(text)) section = { title: named.title, level };
      else if (!section || level <= section.level) section = null;
    }

    if (block.kind === "table_row" && block.cells && block.header) {
      if (block.header !== lastHeader) {
        tableCols = analyzeHeader(block.header);
        lastHeader = block.header;
      }
      const cols = tableCols!;
      if (cols.week !== undefined) {
        // The week number, not the start of a date in a merged "Wk Date" column ("11/23" is not week 11).
        const n = (block.cells[cols.week] ?? "").match(/^\D*?(\d{1,2})\b(?!\s*[/.-]\s*\d)/);
        if (n) weekCtx = Number(n[1]);
      }
      // "Due" can hold either task names on a schedule or dates in a list of assignments.
      const bare = cols.bareDue;
      const deadline = cols.deadline ?? (bare !== undefined && !findTitles(block.cells[bare] ?? "").length ? bare : undefined);
      const dateIdx = deadline ?? cols.date ?? block.cells.findIndex((cell, i) =>
        !cols.ignored.has(i) && !findTitles(cell).some((t) => !t.weak) && findDates(cell, ctx).some((d) => d.dayCertain));
      const dateCell = block.cells[dateIdx] ?? "";
      let rowDate = dateCell ? findDates(dateCell, ctx)[0] ?? null : null;
      // A week or TBD in a deadline column must keep its stated precision. A weekday inside
      // "Friday of Week 5" is relative to that week, not to the day the document was imported.
      if (deadline !== undefined && (findWeekRefs(dateCell).length || mentionsFinalsWeek(dateCell) || pendingDeadline(dateCell) === "date")) rowDate = null;
      let dueCell = deadline === undefined && !pendingDeadline(dateCell) ? undefined : dateCell;
      const singleDateColumn = deadline === undefined || (cols.date === undefined && cols.ignored.size === 0);
      if (rowDate && !rowDate.hasTime) {
        const timeCell = cols.dueTime !== undefined ? block.cells[cols.dueTime] : block.cells.find((cell, i) =>
          i !== dateIdx && singleDateColumn && /^(?:time)?$/i.test(block.header?.[i]?.trim() ?? "") && isTimeCell(cell));
        if (cols.dueTime !== undefined && timeCell && pendingDeadline(timeCell)) {
          dueCell = `${dateCell} | ${block.header[cols.dueTime]}: ${timeCell}`;
        } else if (timeCell && isTimeCell(timeCell)) {
          const datedTime = `${dateCell} ${timeCell.trim()}`;
          rowDate = findDates(datedTime, ctx)[0] ?? rowDate;
          if (deadline !== undefined) dueCell = datedTime;
        }
      }
      const note = cols.notes === undefined ? "" : block.cells[cols.notes]?.trim() ?? "";
      // Only a note made entirely of a date/time can supply the schedule for a single exam.
      // Office hours or another task mentioned in prose are separate events.
      const noteDates = note && deadline === undefined ? findDates(note, ctx) : [];
      const parsedNote = noteDates.length === 1 ? noteDates[0] : null;
      const pureTimeNote = parsedNote?.dayCertain && parsedNote.hasTime &&
        !normalizeDateText(note).replace(parsedNote.text, "").replace(/[\s.,()]/g, "");
      const examTitles = pureTimeNote ? block.cells.flatMap(cell => findTitles(cell)).filter(t => EXAM_TYPES.includes(inferType(t.title))) : [];
      const qualifier = /^(?:optional|extra[- ]credit|bonus|not required)[.!]?$/i.test(note) || CONDITION.test(note) && /^only if\b/i.test(note) ? note : undefined;
      if (mayStateSkip(text)) skipStatements.push({ text: block.cells.join(" | "), short: true, week: weekCtx, date: rowDate });
      // A merged lesson cell may contain its own explicit deadline outside the due column.
      const hasWorkColumn = cols.due.some(i => i !== deadline && i !== cols.dueTime);
      for (const [ci, value] of block.cells.entries()) {
        const cell = value.trim();
        if (cols.ignored.has(ci) || ci === cols.week || ci === cols.dueTime || (ci === cols.notes && (pureTimeNote || qualifier))) continue;
        if (ci === deadline && !findTitles(cell).length) continue;
        if (!cols.due.includes(ci) && (ci === cols.date || (hasWorkColumn && !/\b(?:due|deadline)\b/i.test(cell) && !findTitles(cell).some(t => EXAM_TYPES.includes(inferType(t.title)) && !t.weak)))) continue;
        if (!cell || /^[-–—]+$/.test(cell)) continue;
        const isDueCol = cols.due.includes(ci) && /\b(due|deadline|deliverable|what'?s due|assignment|homework|hw)\b/i.test(block.header[ci] ?? "");
        for (const item of cell.split(/\s*(?:<br>|\n|;|•)\s*/)) {
          if (!item.trim()) continue;
          const titles = examTitles.length === 1 ? findTitles(item) : [];
          const examNote = titles.length === 1 && titles[0].title === examTitles[0].title;
          const timing = examNote ? note : (ci === deadline ? undefined : dueCell);
          emit(weekNumbered(item.trim(), abbreviations), block, examNote ? parsedNote : rowDate, isDueCol, false, block.header[ci], timing, qualifier);
        }
      }
      continue;
    }
    for (const seg of segmentsOf(text)) emit(weekNumbered(seg, abbreviations), block, dayCtx, false, dayCtx !== null);
  }
  skips = resolveSkips(skipStatements, ctx, candidates);
  for (const r of recurring) emitRecurring(...r);
  for (const s of docFacts.series) emitSeries(s);
  reconcileSeries(candidates);
  applyPolicies(candidates, docFacts.policies);
  flagDoubtful(candidates, skips, ctx);
  return { candidates: flagConflictingDays(trimToListedWeeks(pruneRedundantSeries(dedupeWithinDocument(candidates)))), warnings };
}

/**
 * A recurring rule ("assignments are always due on Tuesday") is redundant when the source also
 * lists the individual items: drop the generated series if ≥2 explicit items of the same kind fall
 * on the series' dates.
 */
export function pruneRedundantSeries(cands: Candidate[]): Candidate[] {
  const series = new Map<string, Candidate[]>();
  for (const c of cands) if (c.seriesKey && !isDocumentSeries(c)) series.set(c.seriesKey, [...(series.get(c.seriesKey) ?? []), c]);
  if (series.size === 0) return cands;
  const explicit = cands.filter((c) => !c.seriesKey && c.dueAt);
  const drop = new Set<string>();
  for (const [key, inst] of series) {
    const days = new Set(inst.map((c) => c.dueAt?.slice(0, 10)));
    const fam = (t: string) => (["assignment", "homework", "paper", "project"].includes(t) ? "work" : t);
    const hits = explicit.filter((e) => fam(e.type) === fam(inst[0].type) && days.has(e.dueAt!.slice(0, 10)));
    if (hits.length >= 2) drop.add(key);
  }
  return cands.filter((c) => !c.seriesKey || !drop.has(c.seriesKey));
}

const localDay = (c: Candidate) => DateTime.fromISO(c.dueAt!, { zone: c.timezone ?? "UTC" }).toISODate();
const isDocumentSeries = (c: Candidate) => !!c.seriesKey && /:(series|each:\d+)$/.test(c.seriesKey);

/**
 * Explicit items and a document series that describe the same occurrence become one candidate. An
 * item the source lists by name ("Participation Assignment 1", "Quiz 3") keeps its identity and its
 * stated date, and gains the series' time when it has none. An unnamed mention ("The first quiz is
 * on Friday, October 2") becomes the numbered occurrence it describes (Quiz 1). A placeholder for a
 * series whose weeks are unknown goes away once explicit items of that kind exist.
 */
export function reconcileSeries(cands: Candidate[]): void {
  for (const o of cands.filter((c) => isDocumentSeries(c) && c.dueAt)) {
    const fam = typeFamily(o.type);
    // An explicit exception on the named occurrence takes precedence over its recurring rule.
    if (o.number && cands.some(c => !c.seriesKey && c.dateStatus === "tbd" && normalizeTitle(c.title) === normalizeTitle(o.title) && pendingDeadline(c.evidence) === "date")) {
      cands.splice(cands.indexOf(o), 1);
      continue;
    }
    const match = cands.find((c) => !c.seriesKey && c.dueAt && typeFamily(c.type) === fam && (o.number && c.number ? c.number === o.number : localDay(c) === localDay(o)));
    if (!match) continue;
    const timePending = pendingDeadline(match.evidence) === "time";
    const timed = !timePending && !o.allDay && o.dueAt;
    if (match.number || !o.number) {
      // The named item stays; the series lends it the time the source gives for every occurrence.
      if (match.allDay && match.dateStatus === "time_assumed" && timed && localDay(match) === localDay(o)) {
        match.dueAt = o.dueAt;
        match.startAt = o.startAt ?? match.startAt;
        match.endAt = o.endAt ?? match.endAt;
        match.allDay = false;
        match.dateStatus = "confirmed";
        match.warnings = (match.warnings ?? []).filter((w) => !/no time given|time not stated|time not specified/i.test(w));
        match.evidence = `${match.evidence} · ${o.evidence}`.slice(0, 2000);
        // Listed on the day and given the time the source's own rule states: two statements agree, as when a
        // course-wide due time fills in a listed item's time (applyPolicies).
        match.confidence = Math.min(0.9, Number((match.confidence + 0.1).toFixed(2)));
      }
      cands.splice(cands.indexOf(o), 1);
      continue;
    }
    // An unnamed mention of one occurrence: the occurrence takes its stated date (and time, if any).
    if (timePending || localDay(match) !== localDay(o) || (!match.allDay && match.dueAt !== o.dueAt)) {
      o.dueAt = match.dueAt;
      o.startAt = match.startAt;
      o.endAt = match.endAt;
      o.allDay = match.allDay;
    }
    if (o.dateStatus === "derived") o.dateStatus = o.allDay ? "time_assumed" : "confirmed";
    o.confidence = Math.max(o.confidence, Math.min(match.confidence, 0.9));
    o.warnings = (o.warnings ?? []).filter((w) => !/recurring schedule/.test(w));
    o.evidence = `${match.evidence} · ${o.evidence}`.slice(0, 2000);
    // A student who imported the single mention keeps that task: it becomes this occurrence.
    o.previousExternalIds = [...new Set([...(o.previousExternalIds ?? []), match.externalId, ...(match.previousExternalIds ?? [])])].slice(0, 5);
    cands.splice(cands.indexOf(match), 1);
  }
  for (const p of cands.filter((c) => isDocumentSeries(c) && !c.dueAt && c.dateStatus === "tbd")) {
    if (cands.some((c) => c !== p && !isDocumentSeries(c) && c.dueAt && typeFamily(c.type) === typeFamily(p.type))) cands.splice(cands.indexOf(p), 1);
  }
}

/** A course-wide due time ("Assignments are due on Mondays at 11:59PM") gives a time to items listed without one. */
export function applyPolicies(cands: Candidate[], policies: PolicyInfo[]): void {
  if (!policies.length) return;
  for (const c of cands) {
    if (c.dateStatus !== "time_assumed" || !c.allDay || !c.dueAt || EXAM_TYPES.includes(c.type)) continue;
    const day = DateTime.fromISO(c.dueAt, { zone: c.timezone ?? "UTC" });
    if (pendingDeadline(c.evidence) === "time") continue;
    const p = policyFor(policies, c.title, c.type, day.weekday - 1);
    if (!p || (p.weekday !== null && p.weekday !== day.weekday - 1)) continue;
    c.dueAt = toIso(day.set({ hour: p.time.hour, minute: p.time.minute, second: 0, millisecond: 0 }));
    c.allDay = false;
    c.dateStatus = "confirmed";
    c.dateText = null;
    c.confidence = Math.min(0.9, Number((c.confidence + 0.1).toFixed(2)));
    c.warnings = (c.warnings ?? []).filter((w) => !/no time given|time not specified/i.test(w));
    if (!c.evidence.includes(p.evidence)) c.evidence = `${c.evidence} · ${p.evidence}`.slice(0, 2000);
  }
}

/**
 * One numbered item listed on two different days in a document ("Exam 2" in a run-on schedule line
 * and again in the deliverables table): neither day is trusted, and each names the other for Review.
 */
function flagConflictingDays(cands: Candidate[]): Candidate[] {
  const day = (c: Candidate) => DateTime.fromISO(c.dueAt!, { zone: c.timezone ?? "UTC" }).toISODate()!;
  const groups = new Map<string, Candidate[]>();
  for (const c of cands) {
    if (!c.dueAt || c.seriesKey || !extractNumber(c.title)) continue;
    const k = normalizeTitle(c.title);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  for (const g of groups.values()) {
    const days = [...new Set(g.map(day))];
    if (days.length < 2) continue;
    for (const c of g) {
      const others = days.filter((d) => d !== day(c)).map((d) => DateTime.fromISO(d).toFormat("LLL d"));
      c.confidence = Math.min(c.confidence, 0.5);
      c.warnings = [...(c.warnings ?? []), `Also listed for ${others.join(", ")}.`];
    }
  }
  return cands;
}

/** Same title + same due date twice in one document → keep the most confident. */
function dedupeWithinDocument(cands: Candidate[]): Candidate[] {
  const byKey = new Map<string, Candidate>();
  for (const c of cands) {
    const k = `${normalizeTitle(c.title)}|${c.dueAt ?? c.dateText ?? ""}`;
    const prev = byKey.get(k);
    // A stated time beats "end of day" for the same moment, then the more confident reading.
    const better = !prev || (prev.allDay && !c.allDay) || (prev.allDay === c.allDay && c.confidence > prev.confidence);
    if (better) byKey.set(k, c);
  }
  // Collapse "#2" duplicates that resolved to the same task with no date into the dated one.
  let out = [...byKey.values()];
  // "Week 5 – Midterm Exam" (heading) and "Wed Oct 29: Midterm Exam" are the same exam: keep the dated one.
  out = out.filter(
    (c) =>
      !(c.dateStatus === "week_only" && !c.dueAt && c.startAt && c.endAt) ||
      !out.some((d) => d !== c && d.dueAt && normalizeTitle(d.title) === normalizeTitle(c.title) && d.dueAt >= c.startAt! && d.dueAt <= c.endAt!),
  );
  const localDayKey = (c: Candidate) => normalizeTitle(c.title) + "|" + DateTime.fromISO(c.dueAt!, { zone: c.timezone }).toISODate();
  const timed = new Set(out.filter(c => c.dueAt && !c.allDay).map(localDayKey));
  out = out.filter(c => !c.dueAt || !c.allDay || !timed.has(localDayKey(c)));
  // A bare "Proposal" and "Project Proposal" due the same day in one document are one item.
  out = out.filter((c) => {
    const n = normalizeTitle(c.title);
    if (!c.dueAt || c.number || n.includes(" ")) return true;
    return !out.some((d) => d !== c && d.dueAt && typeFamily(d.type) === typeFamily(c.type) && localDayKey(d).split("|")[1] === localDayKey(c).split("|")[1] && ` ${normalizeTitle(d.title)} `.includes(` ${n} `) && normalizeTitle(d.title) !== n);
  });
  const dated = new Set(out.filter((c) => c.dueAt).map((c) => normalizeTitle(c.title)));
  return out.filter((c) => c.dueAt || c.startAt || !dated.has(normalizeTitle(c.title)) || c.seriesKey);
}

/**
 * Plain text → blocks (one per non-empty line; Markdown-ish headings detected).
 * `mergeWrapped` joins hard-wrapped lines (OCR output, pasted PDFs) back into sentences.
 */
export function blocksFromPlainText(text: string, page?: number, opts: { mergeWrapped?: boolean } = {}): TextBlock[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const merged: string[] = [];
  for (const l of lines) {
    const prev = merged[merged.length - 1];
    const wrapped =
      opts.mergeWrapped &&
      prev !== undefined &&
      !/^#{1,6}\s/.test(l) &&
      !/^([•●▪◦*-]|\d{1,2}[.)])\s/.test(l) &&
      (/([,(:–-]|\b(at|on|by|the|and|to|of|due|from|until|before|is|are|will|be|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?))$/i.test(prev) || (/^[a-z(]/.test(l) && !/[.!?:]$/.test(prev)) || (/^\d{1,2}(:\d{2})?\s*(am|pm)\b/i.test(l) && /\bat$/i.test(prev)));
    if (wrapped) merged[merged.length - 1] = `${prev} ${l}`;
    else merged.push(l);
  }
  return merged.map((l) => {
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) return { text: h[2], kind: "heading" as const, level: h[1].length, page };
    return { text: l, kind: "line" as const, page };
  });
}

export function documentHash(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export { hash as shortHash };
