/**
 * Title / course normalisation used for matching the same item across sources.
 * Pure functions — no I/O.
 */
import type { TaskType } from "./types";

/** Canonical words for common abbreviations, applied token-wise. */
const TOKEN_ALIASES: Record<string, string> = {
  hw: "homework",
  hws: "homework",
  homeworks: "homework",
  assn: "assignment",
  asgn: "assignment",
  asg: "assignment",
  assignments: "assignment",
  pa: "programming assignment",
  ps: "problem set",
  pset: "problem set",
  psets: "problem set",
  proj: "project",
  mt: "midterm",
  "mid-term": "midterm",
  exam: "exam",
  exams: "exam",
  quizzes: "quiz",
  labs: "lab",
  disc: "discussion",
  hwk: "homework",
};

/** Words that carry no identity information. */
const STOP_WORDS = new Set(["the", "a", "an", "of", "for", "and", "to", "in", "on", "due", "submission", "submit", "dsc", "cse"]);

/** Type families that may describe the same thing in different sources. */
const TYPE_FAMILY: Record<TaskType, string> = {
  assignment: "work",
  homework: "work",
  paper: "work",
  reading: "reading",
  lab: "lab",
  discussion: "discussion",
  project: "project",
  presentation: "presentation",
  quiz: "quiz",
  exam: "exam",
  midterm: "exam",
  final: "final",
  other: "other",
};

export function typeFamily(t: TaskType): string {
  return TYPE_FAMILY[t] ?? "other";
}

export function typesCompatible(a: TaskType, b: TaskType): boolean {
  if (a === b) return true;
  const fa = typeFamily(a);
  const fb = typeFamily(b);
  if (fa === fb) return true;
  // A generic "other"/"assignment" label is compatible with most work-like things.
  if (a === "other" || b === "other") return true;
  if ((fa === "work" && fb === "project") || (fa === "project" && fb === "work")) return true;
  if ((fa === "final" && fb === "exam") || (fa === "exam" && fb === "final")) return true;
  return false;
}

/** Strip a trailing Canvas course-code suffix "Homework 1 [DSC190_FA26_A00]". */
export function stripCourseSuffix(title: string): { title: string; code: string | null } {
  const m = title.match(/^(.*?)\s*\[([^\]]{2,80})\]\s*$/);
  if (m) return { title: m[1].trim(), code: m[2].trim() };
  return { title: title.trim(), code: null };
}

function numberWordToDigit(w: string): string | null {
  const words: Record<string, string> = {
    one: "1",
    two: "2",
    three: "3",
    four: "4",
    five: "5",
    six: "6",
    seven: "7",
    eight: "8",
    nine: "9",
    ten: "10",
    first: "1",
    second: "2",
    third: "3",
  };
  return words[w] ?? null;
}

export function normalizeTitle(title: string): string {
  const cleaned = stripCourseSuffix(title)
    .title.toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/([a-z])(\d)/g, "$1 $2") // hw1 -> hw 1
    .replace(/(\d)([a-z]{2,})/g, "$1 $2")
    .replace(/[#_:()[\]{}.,;!?"'`*/\\|–—-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = cleaned
    .split(" ")
    .map((t) => TOKEN_ALIASES[t] ?? t)
    .join(" ")
    .split(" ")
    .map((t) => (/^\d+$/.test(t) ? String(Number(t)) : t)); // "08" -> "8"
  return tokens.join(" ").trim();
}

/** Tokens that identify an item (minus stop words and numbers). */
export function identityTokens(normalized: string): string[] {
  return normalized.split(" ").filter((t) => t && !STOP_WORDS.has(t) && !/^\d+[a-z]?$/.test(t));
}

/**
 * Extract the item number: "Assignment 08" → "8", "HW 3b" → "3b", "Quiz #2" → "2", "Lab Two" → "2".
 * Returns null when the title has no number.
 */
export function extractNumber(title: string): string | null {
  const t = stripCourseSuffix(title).title.toLowerCase();
  const m = t.match(
    /\b(?:homework|hw|assignment|assn|asgn|pa|ps|problem\s*set|pset|project|proj|lab|quiz|midterm|exam|test|discussion|disc|reading|paper|essay|milestone|checkpoint|worksheet|week|module|unit|part|chapter|ch|presentation|report|reflection)\s*#?\s*0*(\d{1,3}[a-z]?(?:\s*[-–]\s*\d{1,3}\b)?)\b/,
  );
  // A range ("assignments 2-4") is its own identity, never the first number of it.
  if (m) return m[1].replace(/\s+/g, "").replace("–", "-");
  const w = t.match(/\b(?:homework|assignment|project|lab|quiz|midterm|exam|paper)\s+(one|two|three|four|five|six|seven|eight|nine|ten|first|second|third)\b/);
  if (w) return numberWordToDigit(w[1]);
  const lone = t.match(/(?:^|\s)#?0*(\d{1,2}[a-z]?)(?:\s|$|:)/);
  if (lone) return lone[1];
  // Letter identifiers: "Homework A" / "Homework B", "Project Part C", "Lab B". Only a single letter
  // right after an item word, so "Project A Proposal" → "a", but "Read a chapter" doesn't match.
  const letter = t.match(/\b(?:homework|hw|assignment|project|part|lab|quiz|exam|midterm|problem\s*set|pset|phase|milestone|checkpoint|module|unit|section|option|version)\s+([a-h])(?=$|[\s:.,)–—-])/);
  if (letter && !(letter[1] === "a" && /\b(?:homework|assignment|project|lab|quiz|exam)\s+a\s+[a-z]{3,}/.test(t))) return letter[1];
  return null;
}

/**
 * Sessions *about* an exam are not the exam: "Midterm tutoring hours", "Final Exam Review Session",
 * "Practice midterm", "Quiz 3 solutions" (seen in a real UCSD Canvas feed, V2 validation). A graded
 * "Review Quiz" is still a quiz.
 */
export const EXAM_SUPPORT = /\b(tutoring|tutor|office\s+hours?|study\s+(session|group|hall)|q\s*&\s*a|help\s+(session|hours)|prep|preparation|recap|walk-?through|solutions?|practice|(midterm|exam|final|quiz)\s+review|review\s+(session|for))\b/i;

/** A gathering, whatever work its title mentions ("Lecture: Project 2 intro", "Group project meeting"). */
const SESSION = /\b(lectures?|meetings?|seminars?|workshops?|recitations?)\b/i;
const WORK_TYPES: TaskType[] = ["assignment", "homework", "project", "paper", "reading"];

/**
 * What an entry in a calendar is, when the platform doesn't mark it as an assignment: an exam or a
 * lecture that happens at a time, or work that is due. Work is due when the title says so, or when a
 * piece of work is a single moment or a bare day, the way calendars write a deadline. Anything else
 * that has a start is an event and never becomes a deadline.
 */
export function readCalendarEntry(title: string, hasLength: boolean): { type: TaskType; deadline: boolean } {
  let type = inferType(title);
  if (["exam", "midterm", "final"].includes(type)) return { type, deadline: false };
  if (SESSION.test(title)) return { type: ["lab", "discussion", "presentation"].includes(type) ? type : "other", deadline: false };
  if (/\b(due|deadline|submit|submission|hand[- ]?in|turn[- ]?in)\b/i.test(title)) return { type, deadline: true };
  if (type === "quiz") return { type, deadline: false };
  return { type, deadline: !hasLength && WORK_TYPES.includes(type) };
}

/** Infer a task type from free text (title or context). */
export function inferType(text: string): TaskType {
  const type = inferTypeRaw(text);
  if (["exam", "midterm", "final", "quiz"].includes(type) && EXAM_SUPPORT.test(text)) return "other";
  return type;
}

function inferTypeRaw(text: string): TaskType {
  const t = text.toLowerCase();
  // "final" alone is the exam only when it stands alone ("Final: Dec 10", "Finals week"); "final submission",
  // "final draft" and "final project" are not.
  if (
    (/\bfinal\s+(exam|examination|test|assessment)\b|\bfinals\b|^\W*final\W*$|\bfinal\s*[:(–—-]/.test(t) || (/\bfinal\b/.test(t) && !/\bfinal\s+[a-z]/.test(t))) &&
    !/final\s+(project|paper|report|presentation|submission|draft|version|deliverable|write-?up|grades?)/.test(t)
  )
    return "final";
  if (/\bmid-?\s?terms?\b(?!\s+(project|paper|report|presentation|essay))/.test(t)) return "midterm";
  if (/\b(exam|examination|test)\b/.test(t)) return "exam";
  if (/\bquiz(zes)?\b/.test(t)) return "quiz";
  if (/\bpresentation|\bpresent\b|\bdemo day\b|\bposter\b/.test(t)) return "presentation";
  if (/\bproject|\bproj\b|\bmilestone\b|\bcapstone\b/.test(t)) return "project";
  if (/\b(paper|essay|report|write-?up|proposal)\b/.test(t)) return "paper";
  if (/\blabs?\b/.test(t)) return "lab";
  if (/\bdiscussion (post|assignment|board|response|worksheet)|\bdiscussion\s*#?\d/.test(t)) return "discussion";
  if (/\breading|\bread\b|\bchapter\b|\bresponse\b/.test(t)) return "reading";
  if (/\b(homework|hw\s*\d|hw\b|problem set|pset|ps\s*\d)/.test(t)) return "homework";
  if (/\b(assignment|assn|asgn|pa\s*\d|mp\s*\d|worksheet|exercise)/.test(t)) return "assignment";
  return "other";
}

/**
 * Course code normalisation.
 *   "DSC190_FA26_A00" → "DSC 190", "dsc 190" → "DSC 190", "CSE 12B" → "CSE 12B",
 *   "DSC 190 - Tools of the Trade" → "DSC 190".
 */
export function normalizeCourseCode(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.toUpperCase();
  const m = s.match(/\b([A-Z]{2,5})\s*[-_ ]?\s*(\d{1,3}[A-Z]{0,2})(?=$|[^A-Z0-9]|_)/);
  if (!m) return null;
  return `${m[1]} ${m[2]}`;
}

/** All course codes mentioned in a string (deduplicated, normalised). */
export function findCourseCodes(text: string): string[] {
  const out = new Set<string>();
  const re = /\b([A-Z]{2,5})\s?[-_]?\s?(\d{1,3}[A-Z]{0,2})\b/g;
  let m: RegExpExecArray | null;
  const IGNORE = new Set(["PM", "AM", "PST", "PDT", "PT", "UTC", "GMT", "EST", "EDT", "ET", "CST", "CDT", "MST", "MDT", "ROOM", "PAGE", "WEEK", "HW", "PA", "PS", "Q", "AT", "ID", "UCSD", "COVID", "ISO", "RFC", "HTTP", "LAB", "QUIZ", "TO", "OR", "OF", "IN", "ON", "BY", "FA", "WI", "SP", "SU", "CH", "SEC", "MT", "EX", "NO", "FALL", "TERM", "UNIT", "PART", "TEST", "EXAM", "STEP"]);
  while ((m = re.exec(text))) {
    if (IGNORE.has(m[1])) continue;
    out.add(`${m[1]} ${m[2]}`);
  }
  return [...out];
}

/** Dice coefficient over identity tokens. */
export function tokenSimilarity(a: string, b: string): number {
  const ta = new Set(identityTokens(a));
  const tb = new Set(identityTokens(b));
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return (2 * inter) / (ta.size + tb.size);
}

/** Share of the smaller token set contained in the larger ("Assignment 8" ⊂ "Assignment 8: SSH" → 1). */
export function tokenContainment(a: string, b: string): number {
  const ta = new Set(identityTokens(a));
  const tb = new Set(identityTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

/** Clean up whitespace / markdown noise for display titles. */
export function cleanTitle(title: string): string {
  return title
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s:–—-]+|[\s:–—-]+$/g, "")
    .trim()
    .slice(0, 300);
}

export { COURSE_COLORS, pickCourseColor } from "@/lib/course-colors";
