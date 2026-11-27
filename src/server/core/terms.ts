/**
 * Academic term presets. UCSD dates verified against the official
 * "Academic and Administrative Calendar 2026–2027" (blink.ucsd.edu, last updated 2026-10-07).
 * Other schools: users create a custom term (start/end, week-1 Monday, finals window).
 */
import { DateTime } from "luxon";
import type { TermInfo } from "./types";

export interface TermPreset extends TermInfo {
  id: string;
  school: string;
}

export const TERM_PRESETS: TermPreset[] = [
  {
    id: "ucsd-fa26",
    school: "UC San Diego",
    name: "Fall 2026",
    startDate: "2026-09-21", // quarter begins (Mon); instruction begins Thu Sep 24 (Week 0)
    endDate: "2026-12-12",
    week1Start: "2026-09-28",
    finalsStart: "2026-12-05",
    finalsEnd: "2026-12-12",
    timezone: "America/Los_Angeles",
  },
  {
    id: "ucsd-wi27",
    school: "UC San Diego",
    name: "Winter 2027",
    startDate: "2027-01-04",
    endDate: "2027-03-20",
    week1Start: "2027-01-04",
    finalsStart: "2027-03-13",
    finalsEnd: "2027-03-20",
    timezone: "America/Los_Angeles",
  },
  {
    id: "ucsd-sp27",
    school: "UC San Diego",
    name: "Spring 2027",
    startDate: "2027-03-24",
    endDate: "2027-06-11",
    week1Start: "2027-03-29",
    finalsStart: "2027-06-05",
    finalsEnd: "2027-06-11",
    timezone: "America/Los_Angeles",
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

/** The preset covering `now`, else the next upcoming one. */
export function currentPreset(now: DateTime = DateTime.now()): TermPreset | undefined {
  const d = now.toISODate()!;
  return TERM_PRESETS.find((p) => p.startDate <= d && d <= p.endDate) ?? TERM_PRESETS.find((p) => p.startDate > d);
}

export function weekOfDate(date: DateTime, term: TermInfo): number | null {
  if (!term.week1Start) return null;
  const w1 = DateTime.fromISO(term.week1Start, { zone: term.timezone }).startOf("day");
  return Math.floor(date.setZone(term.timezone).startOf("day").diff(w1, "days").days / 7) + 1;
}
