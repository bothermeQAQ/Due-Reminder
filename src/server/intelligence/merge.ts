/**
 * Rule-based and semantic results for the same source, combined:
 * - Deterministic results stay as they are when they have a date.
 * - Semantic results add what the rules didn't find.
 * - When the rules found an item but no date, the semantic date is suggested under the rule-based
 *   item's id, so the student's task stays one task.
 * - When both give one item a date and the days differ, neither is trusted: the rule-based item goes
 *   to Review with the other date. For an item the rules list several times (a weekly item without
 *   numbers), another day is another instance, suggested on its own.
 * Every semantic suggestion goes through Review (see routeCandidates).
 */
import { DateTime } from "luxon";
import { sameItemTitle } from "../core/matching";
import type { Candidate } from "../core/types";

/** Below every auto-import threshold, so the item is reviewed. */
const DISAGREEMENT_CONFIDENCE = 0.45;

const day = (c: Candidate) => (c.dueAt ? DateTime.fromISO(c.dueAt, { zone: c.timezone ?? "UTC" }).toISODate() : null);

export function mergeSemantic(rules: Candidate[], semantic: Candidate[]): Candidate[] {
  const out = rules.map((c) => ({ ...c }));
  for (const s of semantic) {
    const same = rules.flatMap((_, i) => (sameItemTitle(out[i], s) ? [i] : []));
    if (!same.length) {
      out.push(s);
      continue;
    }
    const sDay = day(s);
    if (!sDay) continue;
    const dated = same.filter((i) => day(out[i]));
    if (!dated.length) {
      // The rules know the item but not its date: the semantic date, as a suggestion, under the same identity.
      if (same.length === 1) {
        const i = same[0];
        out[i] = { ...s, externalId: out[i].externalId, previousExternalIds: out[i].previousExternalIds, seriesKey: out[i].seriesKey ?? s.seriesKey };
      }
      continue;
    }
    if (dated.some((i) => day(out[i]) === sDay)) continue;
    if (dated.length > 1) {
      out.push(s);
      continue;
    }
    // One item, two dates: ask the student rather than pick one.
    const o = out[dated[0]];
    o.confidence = Math.min(o.confidence, DISAGREEMENT_CONFIDENCE);
    const note = `The source also gives ${DateTime.fromISO(sDay).toFormat("LLL d")}.`;
    if (!(o.warnings ?? []).includes(note)) o.warnings = [...(o.warnings ?? []), note];
  }
  return out;
}
