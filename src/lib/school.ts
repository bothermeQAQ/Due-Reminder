import type { CalendarSystem, SchoolDTO } from "@/lib/types";

/**
 * Loose comparison for school names as students type them, so "UCSD", "UC San Diego" and
 * "University of California, San Diego" all find the same published term calendar.
 */
export function schoolKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function matchesSchool(names: string[], typed: string | null | undefined): boolean {
  const k = schoolKey(typed ?? "");
  return k.length > 0 && names.some((n) => schoolKey(n) === k);
}

/** How a school's academic year is divided, as the federal college directory records it. */
export const CALENDAR_LABEL: Record<CalendarSystem, string> = {
  semester: "Semesters",
  quarter: "Quarters",
  trimester: "Trimesters",
  "4-1-4": "4-1-4 (two semesters and a January term)",
  other: "Its own academic calendar",
  varies: "Different calendars by program",
  continuous: "Continuous enrollment",
};

/** "La Jolla, CA · Quarters" */
export function schoolPlace(s: SchoolDTO): string {
  return [s.city && s.state ? `${s.city}, ${s.state}` : s.state, s.calendar ? CALENDAR_LABEL[s.calendar] : null].filter(Boolean).join(" · ");
}
