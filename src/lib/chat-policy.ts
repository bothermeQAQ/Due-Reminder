/** Class chat choices the web staff screens need too: terms and the reasons a request can be declined. */

export const TERM_SEASONS = ["fall", "winter", "spring", "summer", "summer1", "summer2"] as const;
export type TermSeason = (typeof TERM_SEASONS)[number];
export const SEASON_LABELS: Record<TermSeason, string> = {
  fall: "Fall",
  winter: "Winter",
  spring: "Spring",
  summer: "Summer",
  summer1: "Summer Session I",
  summer2: "Summer Session II",
};

/** When each term can start and end, as "MM-DD" with a year offset. Wide enough for quarters and semesters. */
const TERM_DATES: Record<TermSeason, { start: [string, string]; end: [string, string]; startYear?: number; endYear?: number }> = {
  fall: { start: ["07-15", "11-15"], end: ["09-15", "01-31"], endYear: 1 },
  winter: { start: ["11-15", "02-28"], end: ["01-01", "04-30"], startYear: -1 },
  spring: { start: ["01-01", "05-15"], end: ["02-15", "07-15"] },
  summer: { start: ["05-01", "08-31"], end: ["05-15", "09-30"] },
  summer1: { start: ["05-01", "08-31"], end: ["05-15", "09-30"] },
  summer2: { start: ["05-01", "08-31"], end: ["05-15", "09-30"] },
};

/** Whether "yyyy-MM-dd" term dates can belong to the named term: "Winter 2027" can't end in June 2027. */
export function datesFitTerm(season: string, year: number, startsOn: string | null, endsOn: string): boolean {
  const w = TERM_DATES[season as TermSeason];
  if (!w) return true;
  const fits = (day: string, first: string, last: string) => day >= first && day <= last;
  return fits(endsOn, `${year}-${w.end[0]}`, `${year + (w.endYear ?? 0)}-${w.end[1]}`) && (!startsOn || (startsOn <= endsOn && fits(startsOn, `${year + (w.startYear ?? 0)}-${w.start[0]}`, `${year}-${w.start[1]}`)));
}

/** The year a new chat for this term most likely means: the next one that isn't about to end. `today` is "yyyy-MM-dd". */
export function upcomingTermYear(season: TermSeason, today: string): number {
  const year = Number(today.slice(0, 4));
  const over: Record<TermSeason, string> = { fall: "12-01", winter: "03-15", spring: "06-01", summer: "08-31", summer1: "07-15", summer2: "08-31" };
  return today.slice(5) > over[season] ? year + 1 : year;
}

export const DECLINE_REASONS = {
  enrollment_not_confirmed: "Enrollment couldn’t be confirmed.",
  wrong_course: "This request looks like it’s for another course.",
  wrong_term: "This request looks like it’s for another term.",
  display_name: "Choose a different display name.",
  other: "Not approved.",
} as const;
export type DeclineReason = keyof typeof DECLINE_REASONS;
