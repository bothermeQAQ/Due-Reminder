/**
 * Finds a school's Canvas address with Instructure's public school directory (the same search the
 * Canvas Student app uses when you tap "Find my school"). Only the school name is sent; nothing
 * about the student. Used to link straight to the student's Canvas Calendar, where the private
 * Calendar Feed link is.
 */
import type { CanvasSchoolDTO, SchoolDTO } from "@/lib/types";

const DIRECTORY = "https://canvas.instructure.com/api/v1/accounts/search";
const cache = new Map<string, { at: number; results: CanvasSchoolDTO[] }>();
const DAY = 24 * 3600 * 1000;

async function search(term: string): Promise<CanvasSchoolDTO[]> {
  const key = term.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.results;
  const url = `${DIRECTORY}?search_term=${encodeURIComponent(term)}&per_page=50`;
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000), redirect: "error" });
  if (!res.ok) throw new Error(`Canvas directory answered ${res.status}`);
  const rows = (await res.json()) as Array<{ name?: unknown; domain?: unknown }>;
  const results = (Array.isArray(rows) ? rows : [])
    .filter((r): r is { name: string; domain: string } => typeof r.name === "string" && typeof r.domain === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(r.domain))
    .map((r) => ({ name: r.name.trim(), domain: r.domain.toLowerCase() }));
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: Date.now(), results });
  return results;
}

/** Search words for a school from the U.S. list: its name, its campus ("San Diego") and its web name ("ucsd"). */
export function directoryTerms(school: SchoolDTO): string[] {
  const terms = new Set<string>();
  terms.add(school.name.replace(/-/g, " "));
  const campus = school.name.split("-").slice(1).join(" ").trim();
  if (campus.length >= 4 && !/campus$/i.test(campus)) terms.add(campus);
  else if (campus) terms.add(school.name.split("-")[0].trim());
  const stem = school.web?.replace(/\.edu$/, "").split(".").pop();
  if (stem && stem.length >= 3) terms.add(stem);
  return [...terms].slice(0, 3);
}

/** How likely a directory entry is to be the school's main Canvas (its own domain first). */
function rank(r: CanvasSchoolDTO, school: SchoolDTO | null): number {
  if (!school?.web) return 0;
  const web = school.web.toLowerCase();
  const stem = web.replace(/\.edu$/, "").split(".").pop() ?? "";
  let score = 0;
  if (r.domain === web || r.domain.endsWith(`.${web}`)) score += 3;
  else if (stem && (r.domain.startsWith(`${stem}.`) || r.domain.startsWith(`${stem}-`))) score += 2;
  // Extension, continuing-education and single-department instances are rarely what a student means.
  if (/extension|extended|continuing|professional|executive|faculty|staff|alumni|test|sandbox|catalog|high school|parent|observer/i.test(r.name)) score -= 2;
  if (stem && r.domain.split(".")[0] === stem) score += 1;
  return score;
}

export async function findCanvasSchools(query: string, school: SchoolDTO | null): Promise<CanvasSchoolDTO[]> {
  const terms = query.trim() ? [query.trim().slice(0, 80)] : school ? directoryTerms(school) : [];
  if (!terms.length) return [];
  const lists = await Promise.all(terms.map((t) => search(t).catch(() => [] as CanvasSchoolDTO[])));
  const seen = new Set<string>();
  const merged: CanvasSchoolDTO[] = [];
  for (const r of lists.flat()) {
    if (seen.has(r.domain)) continue;
    seen.add(r.domain);
    merged.push(r);
  }
  const ranked = merged.map((r, i) => ({ r, i, s: rank(r, school) })).sort((a, b) => b.s - a.s || a.i - b.i);
  // Once the school's own Canvas turns up, other schools that merely share a city name are noise.
  const own = ranked[0] && ranked[0].s >= 2 ? ranked.filter((x) => x.s >= 1) : ranked;
  return own.slice(0, 8).map((x) => x.r);
}
