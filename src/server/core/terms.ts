/**
 * Published term calendars, offered only to students who say they attend that school (no account
 * starts with any school's calendar). UCSD dates verified against the official
 * "Academic and Administrative Calendar 2026–2027" (blink.ucsd.edu, last updated 2026-10-07),
 * holidays included (checked again 2026-12-03).
 * Everyone else enters their own term dates (start/end, when week 1 begins, an optional finals window).
 */
import { DateTime } from "luxon";
import { matchesSchool } from "@/lib/school";
import type { TermInfo } from "./types";

export interface TermPreset extends TermInfo {
  id: string;
  school: string;
  /** Names a student might type for this school. */
  schools: string[];
}

const UCSD = { school: "UC San Diego", schools: ["UC San Diego", "UCSD", "University of California, San Diego", "University of California-San Diego"] };

export const TERM_PRESETS: TermPreset[] = [
  {
    id: "ucsd-fa26",
    ...UCSD,
    name: "Fall 2026",
    startDate: "2026-09-21", // quarter begins (Mon); instruction begins Thu Sep 24 (Week 0)
    endDate: "2026-12-12",
    week1Start: "2026-09-28",
    finalsStart: "2026-12-05",
    finalsEnd: "2026-12-12",
    timezone: "America/Los_Angeles",
    holidays: [
      { date: "2026-11-11", name: "Veterans Day" },
      { date: "2026-11-26", name: "Thanksgiving" },
      { date: "2026-11-27", name: "Thanksgiving" },
    ],
  },
  {
    id: "ucsd-wi27",
    ...UCSD,
    name: "Winter 2027",
    startDate: "2027-01-04",
    endDate: "2027-03-20",
    week1Start: "2027-01-04",
    finalsStart: "2027-03-13",
    finalsEnd: "2027-03-20",
    timezone: "America/Los_Angeles",
    holidays: [
      { date: "2027-01-18", name: "Martin Luther King Jr. Day" },
      { date: "2027-02-15", name: "Presidents' Day" },
    ],
  },
  {
    id: "ucsd-sp27",
    ...UCSD,
    name: "Spring 2027",
    startDate: "2027-03-24",
    endDate: "2027-06-11",
    week1Start: "2027-03-29",
    finalsStart: "2027-06-05",
    finalsEnd: "2027-06-11",
    timezone: "America/Los_Angeles",
    holidays: [
      { date: "2027-03-26", name: "Farmworkers Day" },
      { date: "2027-05-31", name: "Memorial Day" },
    ],
  },
];

/** Parse "Fall 2026", "FA26", "Winter Quarter 2027", "Spring Semester 2027". */
export function detectTermName(text: string): string | null {
  const long = text.match(/\b(Fall|Autumn|Winter|Spring|Summer)\s+(?:Quarter|Semester|Term|Session)?\s*,?\s*(20\d{2})\b/i);
  if (long) return `${cap(long[1] === "Autumn" ? "Fall" : long[1])} ${long[2]}`;
  const short = text.match(/\b(FA|WI|SP|SU|S1|S2)\s?'?(\d{2})\b/);
  if (short) {
    const map: Record<string, string> = { FA: "Fall", WI: "Winter", SP: "Spring", SU: "Summer", S1: "Summer", S2: "Summer" };
    return `${map[short[1]]} 20${short[2]}`;
  }
  return null;
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export function presetByName(name: string): TermPreset | undefined {
  return TERM_PRESETS.find((p) => p.name.toLowerCase() === name.toLowerCase());
}

/** Published calendars for the school the student named (none when they named no school). */
export function presetsForSchool(school: string | null | undefined): TermPreset[] {
  return TERM_PRESETS.filter((p) => matchesSchool(p.schools, school));
}

/** The published term a school is in on `now`, or else the next one to start. */
export function schoolTermOn(school: string | null | undefined, now: DateTime): TermPreset | undefined {
  const presets = presetsForSchool(school);
  const day = (p: TermPreset) => now.setZone(p.timezone ?? "UTC").toISODate()!;
  return presets.find((p) => p.startDate <= day(p) && day(p) <= p.endDate)
    ?? presets.filter((p) => p.startDate > day(p)).sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
}

export function weekOfDate(date: DateTime, term: TermInfo): number | null {
  if (!term.week1Start) return null;
  const w1 = DateTime.fromISO(term.week1Start, { zone: term.timezone }).startOf("day");
  return Math.floor(date.setZone(term.timezone).startOf("day").diff(w1, "days").days / 7) + 1;
}
