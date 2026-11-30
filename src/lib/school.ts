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
