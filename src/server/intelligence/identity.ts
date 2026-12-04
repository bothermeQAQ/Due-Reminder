/**
 * Which candidates describe the same obligation. Used to remove a reading's own duplicates (a
 * series occurrence that is also listed by name) and to line a reading up with the rule-based result
 * for the same source (merge.ts).
 *
 * A title alone is not an identity: "Quiz 1" and "Weekly Quiz Redemption 1" are different work a week
 * apart. Two items are the same when:
 * - their titles name the same item ("Assignment 01: The Haunted Server" and "Assignment 1": same
 *   words before a subtitle, same number), on any day for a numbered item, or both undated; or
 * - they fall on the same day and their titles are related: one's words contain the other's
 *   ("Guided Project 1" and "Project 1"), or one is the other's initials ("MA 1" and "Methodology
 *   Assignment 1"), with no conflicting numbers and compatible kinds.
 */
import { DateTime } from "luxon";
import { extractNumber, normalizeTitle, typesCompatible } from "../core/normalize";
import type { Candidate } from "../core/types";

type Item = Pick<Candidate, "title" | "type" | "dueAt" | "startAt" | "dateStatus" | "timezone">;

const UNDATED = new Set(["tbd", "week_only"]);
const FILLER = new Set(["the", "a", "an", "of", "for", "and", "to", "in", "on", "due", "by", "week"]);
const MONTHS = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*$/;

/** Local day of a dated item; null for an item with no day. */
export function itemDay(c: Item): string | null {
  const at = c.dueAt ?? c.startAt;
  if (!at || UNDATED.has(c.dateStatus)) return null;
  return DateTime.fromISO(at, { zone: c.timezone ?? "UTC" }).toISODate();
}

/** The title before a subtitle, normalised, with leading zeros dropped: "Assignment 01: X" → "assignment 1". */
export function identityKey(title: string): string {
  const head = title.split(/\s*:\s+|\s+[—–-]\s+/)[0] || title;
  return normalizeTitle(head).replace(/\b0+(\d)/g, "$1");
}

/**
 * Words that name the item, without numbers, dates and filler. Normalised (abbreviations expanded,
 * "hw" → "homework") for comparing words; as written for initials, so "PA" stays "pa".
 */
function words(title: string, asWritten = false): string[] {
  const t = title.replace(/\([^)]*\)/g, " ");
  const text = asWritten ? t.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/([a-z])(\d)/g, "$1 $2") : normalizeTitle(t);
  return text.split(" ").filter((w) => w && !/^\d+[a-z]?$/.test(w) && w.length > 1 && !FILLER.has(w) && !MONTHS.test(w));
}

const initials = (ws: string[], n: number) => ws.slice(0, n).map((w) => w[0]).join("");

function related(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (!wa.length || !wb.length) return 0;
  const sa = new Set(wa);
  const sb = new Set(wb);
  const inter = [...sa].filter((w) => sb.has(w)).length;
  const jaccard = inter / new Set([...sa, ...sb]).size;
  if (inter === sa.size || inter === sb.size) return jaccard;
  // "MA 1" / "Methodology Assignment 1": a short first word that is the other's initials.
  const ra = words(a, true);
  const rb = words(b, true);
  if (!ra.length || !rb.length) return 0;
  for (const [x, y] of [[ra, rb], [rb, ra]]) {
    const head = x[0];
    if (head.length >= 2 && head.length <= 4 && y.length >= head.length && initials(y, head.length) === head) return 0.5;
  }
  return 0;
}

/**
 * How strongly two items are the same obligation: 0 when they aren't. Higher is stronger, so a
 * one-to-one assignment prefers the closest pair.
 */
export function sameObligation(a: Item, b: Item): number {
  if (!typesCompatible(a.type, b.type)) return 0;
  const da = itemDay(a);
  const db = itemDay(b);
  const na = extractNumber(a.title);
  const nb = extractNumber(b.title);
  if (identityKey(a.title) === identityKey(b.title)) {
    if (da && da === db) return 4;
    // Numbered items keep their identity across a date change; unnumbered repeats (a weekly
    // "Reading Response") don't.
    if ((na && na === nb) || (!da && !db)) return 3;
    return 0;
  }
  if (!da || da !== db) return 0;
  if (na && nb && na !== nb) return 0;
  const r = related(a.title, b.title);
  return r > 0 ? 1 + r : 0;
}

/**
 * One-to-one pairs between two lists that maximise the number of pairs, then their strength.
 * Exact within each group of items that could pair; groups are small (a day's items).
 */
export function pairUp<A extends Item, B extends Item>(left: A[], right: B[]): Array<[number, number]> {
  const edges = new Map<number, Array<{ j: number; w: number }>>();
  left.forEach((a, i) =>
    right.forEach((b, j) => {
      const w = sameObligation(a, b);
      if (w > 0) edges.set(i, [...(edges.get(i) ?? []), { j, w }]);
    }),
  );
  // Connected groups of the pairing graph.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x);
    if (p === undefined || p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const union = (x: string, y: string) => {
    const a = find(x);
    const b = find(y);
    if (a !== b) parent.set(a, b);
  };
  for (const [i, es] of edges) for (const { j } of es) union(`l${i}`, `r${j}`);
  const groups = new Map<string, number[]>();
  for (const i of edges.keys()) groups.set(find(`l${i}`), [...(groups.get(find(`l${i}`)) ?? []), i]);

  const out: Array<[number, number]> = [];
  for (const lefts of groups.values()) {
    const rights = [...new Set(lefts.flatMap((i) => edges.get(i)!.map((e) => e.j)))];
    if (rights.length > 20) {
      // Too large to search exactly (never seen in practice): strongest pairs first.
      const used = new Set<number>();
      const all = lefts.flatMap((i) => edges.get(i)!.map((e) => ({ i, ...e }))).sort((x, y) => y.w - x.w);
      const taken = new Set<number>();
      for (const e of all) if (!taken.has(e.i) && !used.has(e.j)) (taken.add(e.i), used.add(e.j), out.push([e.i, e.j]));
      continue;
    }
    const bit = new Map(rights.map((j, k) => [j, 1 << k]));
    const memo = new Map<string, { n: number; w: number; pairs: Array<[number, number]> }>();
    const best = (k: number, used: number): { n: number; w: number; pairs: Array<[number, number]> } => {
      if (k === lefts.length) return { n: 0, w: 0, pairs: [] };
      const id = `${k}:${used}`;
      const hit = memo.get(id);
      if (hit) return hit;
      let top = best(k + 1, used);
      for (const { j, w } of edges.get(lefts[k])!) {
        const b = bit.get(j)!;
        if (used & b) continue;
        const rest = best(k + 1, used | b);
        const cand = { n: rest.n + 1, w: rest.w + w, pairs: [[lefts[k], j] as [number, number], ...rest.pairs] };
        if (cand.n > top.n || (cand.n === top.n && cand.w > top.w + 1e-9)) top = cand;
      }
      memo.set(id, top);
      return top;
    };
    out.push(...best(0, 0).pairs);
  }
  return out;
}

const statedTime = (c: Candidate): string | null => {
  const at = c.dueAt ?? c.startAt;
  if (!at || c.allDay || c.dateStatus === "time_assumed" || UNDATED.has(c.dateStatus)) return null;
  return DateTime.fromISO(at, { zone: c.timezone ?? "UTC" }).toFormat("HH:mm");
};

/** Which of two duplicates in one reading to keep: an explicitly dated item over a derived one, then a stated time, then more evidence. */
function rank(c: Candidate): number {
  return (c.dateStatus === "confirmed" ? 4 : c.dateStatus === "derived" ? 2 : 0) + (statedTime(c) ? 1 : 0) + Math.min(0.9, (c.evidence?.length ?? 0) / 1000);
}

export function withPreviousIds(c: Candidate, ...ids: Array<string | undefined>): Candidate {
  const all = [...(c.previousExternalIds ?? []), ...ids].filter((x): x is string => !!x && x !== c.externalId);
  return all.length ? { ...c, previousExternalIds: [...new Set(all)].slice(0, 5) } : c;
}

/**
 * One reading's own duplicates removed: the same obligation reported as a series occurrence and by
 * name, or twice in different chunks. The kept item carries the other's id, so a task made from
 * either stays one task.
 */
export function dedupeReading(items: Candidate[]): Candidate[] {
  const order = items.map((_, i) => i).sort((x, y) => rank(items[y]) - rank(items[x]));
  const kept: Candidate[] = [];
  const keptAt: number[] = [];
  for (const i of order) {
    const c = items[i];
    // Required, optional and conditional work under one name are different obligations.
    const dup = kept.findIndex((k) => (k.requirement ?? "required") === (c.requirement ?? "required") && sameObligation(k, c) >= 3);
    if (dup >= 0) {
      kept[dup] = withPreviousIds(kept[dup], c.externalId, ...(c.previousExternalIds ?? []));
      continue;
    }
    kept.push(c);
    keptAt.push(i);
  }
  // Back in the reading's order.
  return keptAt.map((i, k) => [i, kept[k]] as const).sort((x, y) => x[0] - y[0]).map(([, c]) => c);
}

export { statedTime };
