/**
 * U.S. colleges from the federal IPEDS directory (2024 collection, public domain; rebuilt with
 * scripts/build-us-schools.py), searchable by name, common abbreviation, city or state, plus the
 * typical term dates for each academic calendar system.
 *
 * Typical dates are a starting point the student can edit, never presented as a school's official
 * calendar; schools that publish their calendar here (see TERM_PRESETS) get those dates instead.
 */
import { DateTime } from "luxon";
import raw from "@/server/data/us-schools.json";
import type { CalendarSystem, SchoolDTO, TermTemplateDTO } from "@/lib/types";

interface Row {
  id: number;
  name: string;
  alias: string | null;
  city: string;
  state: string;
  web: string | null;
  cal: CalendarSystem | null;
  level: 2 | 4;
  /** IPEDS enrollment size, 1 (under 1,000) to 5 (20,000 and more); 0 when not reported. */
  size: number;
}

const STOP = new Set(["of", "the", "and", "at", "in", "for", "a", "an"]);

export function normalizeSchoolQuery(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

interface Indexed {
  row: Row;
  name: string;
  nameTokens: string[];
  allTokens: string[];
  /** Exact-match keys: initials ("ucsd", "mit"), the web domain's name ("ucsd") and alias words ("ucla"). */
  keys: Set<string>;
}

const INDEX: Indexed[] = (raw as Row[]).map((row) => {
  const name = normalizeSchoolQuery(row.name);
  const nameTokens = name.split(" ").filter(Boolean);
  const alias = normalizeSchoolQuery(row.alias ?? "");
  const aliasTokens = alias.split(" ").filter(Boolean);
  const keys = new Set<string>();
  const initials = nameTokens.filter((w) => !STOP.has(w)).map((w) => w[0]).join("");
  if (initials.length >= 2) keys.add(initials);
  const stem = row.web?.replace(/\.edu$/, "").split(".").pop();
  if (stem && stem.length >= 2) keys.add(stem);
  for (const t of aliasTokens) if (t.length >= 2) keys.add(t);
  // Alias phrases written as "UC San Diego" also count when typed without spaces.
  for (const part of (row.alias ?? "").split(/[|,;]/)) {
    const k = normalizeSchoolQuery(part).replace(/ /g, "");
    if (k.length >= 2) keys.add(k);
  }
  const allTokens = [...nameTokens, ...aliasTokens, ...normalizeSchoolQuery(row.city).split(" "), row.state.toLowerCase()];
  return { row, name, nameTokens, allTokens, keys };
});

const BY_ID = new Map(INDEX.map((x) => [x.row.id, x.row]));

export function schoolDTO(row: Row): SchoolDTO {
  return { id: row.id, name: row.name, city: row.city, state: row.state, web: row.web, calendar: row.cal, level: row.level };
}

export function schoolById(id: number | null | undefined): SchoolDTO | null {
  const row = id == null ? undefined : BY_ID.get(id);
  return row ? schoolDTO(row) : null;
}

const prefixAll = (query: string[], tokens: string[]) => query.every((q) => tokens.some((t) => t.startsWith(q)));

/** Best matches first: abbreviations and exact names, then names starting with the query, then word matches. */
export function searchSchools(query: string, limit = 20): SchoolDTO[] {
  const q = normalizeSchoolQuery(query);
  if (!q) return [];
  const qTokens = q.split(" ");
  const compact = q.replace(/ /g, "");
  const scored: { x: Indexed; score: number }[] = [];
  for (const x of INDEX) {
    let score = 0;
    if (x.name === q) score = 120;
    else if (x.keys.has(compact)) score = 100;
    // A whole-word phrase anywhere in the name ("san diego" in "University of California-San Diego")
    // counts as much as a name starting with it; size then decides.
    else if (` ${x.name}`.includes(` ${q}`)) score = 80;
    else if (x.name.includes(q)) score = 70;
    else if (prefixAll(qTokens, x.nameTokens)) score = 60;
    else if (prefixAll(qTokens, x.allTokens)) score = 40;
    if (score) scored.push({ x, score: score + (x.row.level === 4 ? 5 : 0) + (/-main campus$/i.test(x.row.name) ? 3 : 0) });
  }
  // Among equally good matches, larger schools first (more students are looking for them).
  scored.sort((a, b) => b.score - a.score || b.x.row.size - a.x.row.size || a.x.row.name.length - b.x.row.name.length || a.x.row.name.localeCompare(b.x.row.name));
  return scored.slice(0, limit).map((s) => schoolDTO(s.x.row));
}

// ───────────────────────────── Typical term dates ─────────────────────────────

const iso = (d: DateTime) => d.toISODate()!;
/** The first `weekday` (1 = Monday) on or after the date. */
const onOrAfter = (d: DateTime, weekday: number) => d.plus({ days: (weekday - d.weekday + 7) % 7 });
const nthWeekday = (year: number, month: number, weekday: number, n: number) => onOrAfter(DateTime.utc(year, month, 1), weekday).plus({ weeks: n - 1 });

interface Shape {
  name: string;
  /** Monday of week 1. */
  week1: DateTime;
  /** First day of classes when it isn't the Monday (e.g. after a holiday). */
  start?: DateTime;
  /** Weeks from week 1 to the last day of classes (a Friday), breaks included. */
  weeks: number;
  /** Finals the week after classes end. */
  finals: boolean;
}

function template(calendar: TermTemplateDTO["calendar"], s: Shape): TermTemplateDTO {
  const lastClass = s.week1.plus({ weeks: s.weeks, days: -3 });
  const finalsStart = s.finals ? lastClass.plus({ days: 3 }) : null;
  const end = finalsStart ? finalsStart.plus({ days: 4 }) : lastClass;
  return {
    id: `typical-${calendar}-${s.name.toLowerCase().replace(/ /g, "-")}`,
    name: s.name,
    startDate: iso(s.start ?? s.week1),
    endDate: iso(end),
    week1Start: iso(s.week1),
    finalsStart: finalsStart ? iso(finalsStart) : null,
    finalsEnd: finalsStart ? iso(end) : null,
    calendar,
  };
}

/** One academic year (fall of `y` to spring of `y + 1`) in a calendar system. */
function academicYear(calendar: TermTemplateDTO["calendar"], y: number): TermTemplateDTO[] {
  const labor = nthWeekday(y, 9, 1, 1);
  const mlk = nthWeekday(y + 1, 1, 1, 3);
  switch (calendar) {
    case "semester":
      return [
        template(calendar, { name: `Fall ${y}`, week1: onOrAfter(DateTime.utc(y, 8, 22), 1), weeks: 15, finals: true }),
        // Spring starts the day after Martin Luther King Jr. Day; 15 weeks with spring break.
        template(calendar, { name: `Spring ${y + 1}`, week1: mlk, start: mlk.plus({ days: 1 }), weeks: 15, finals: true }),
      ];
    case "quarter":
      return [
        // 10 weeks of classes plus the Thanksgiving week.
        template(calendar, { name: `Fall ${y}`, week1: onOrAfter(DateTime.utc(y, 9, 20), 1), weeks: 11, finals: true }),
        template(calendar, { name: `Winter ${y + 1}`, week1: onOrAfter(DateTime.utc(y + 1, 1, 3), 1), weeks: 10, finals: true }),
        template(calendar, { name: `Spring ${y + 1}`, week1: onOrAfter(DateTime.utc(y + 1, 3, 27), 1), weeks: 10, finals: true }),
      ];
    case "4-1-4": {
      const spring = onOrAfter(DateTime.utc(y + 1, 2, 1), 1);
      return [
        template(calendar, { name: `Fall ${y}`, week1: labor, start: labor.plus({ days: 1 }), weeks: 14, finals: true }),
        template(calendar, { name: `January Term ${y + 1}`, week1: onOrAfter(DateTime.utc(y + 1, 1, 3), 1), weeks: 4, finals: false }),
        template(calendar, { name: `Spring ${y + 1}`, week1: spring, weeks: 15, finals: true }),
      ];
    }
  }
}

/**
 * Typical terms for a calendar system that are still useful today: the rest of this academic year
 * (including a term that ended in the last three weeks) and, from April, next fall.
 * Trimester, block and other calendars differ too much between schools to guess, so those
 * students get both the semester and quarter shapes to start from.
 */
export function typicalTerms(calendar: CalendarSystem | null, today: DateTime): TermTemplateDTO[] {
  const systems: TermTemplateDTO["calendar"][] = calendar === "semester" || calendar === "quarter" || calendar === "4-1-4" ? [calendar] : ["semester", "quarter"];
  const d = today.toUTC().startOf("day");
  const year = d.month >= 7 ? d.year : d.year - 1;
  const cutoff = iso(d.minus({ weeks: 3 }));
  const out: TermTemplateDTO[] = [];
  for (const sys of systems) {
    const terms = academicYear(sys, year).filter((t) => t.endDate >= cutoff);
    if (d.month >= 4 && d.month < 7) terms.push(academicYear(sys, year + 1)[0]);
    out.push(...terms);
  }
  return out;
}

