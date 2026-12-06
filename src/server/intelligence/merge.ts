/**
 * A semantic reading and the rule-based result for the same unstructured source (a course website,
 * repository or syllabus), reconciled with the reading first:
 *
 * - The reading decides which obligations the sync applies. Rule-based items are not added next to
 *   it, so a deadline the two name differently ("MA 1", "Methodology Assignment 1") is one item.
 * - Where both found the same obligation (identity.ts), it keeps the rule-based identity, so the
 *   student's task stays one task. When the two agree, or the rules know more (a stated time the
 *   reading didn't quote), the rule-based item is used, as sure as the surer of the two. When the reading adds something
 *   (a time, a different day, optional or conditional work), the reading's item is used, under the
 *   rule-based identity. Where the two disagree (another day, another time, a cancellation the rules
 *   didn't read), the source contradicts itself or one of them misread it: the item goes to Review.
 * - A reading item that names several deliverables the rules found apart ("Submit the report and the
 *   slides") stays several items, each under its rule-based title and identity.
 * - Rule-based items the reading didn't confirm are returned as retained: they create nothing, and
 *   they are not evidence that an existing task was removed.
 *
 * Only a successful, complete reading reaches this function; otherwise the rule-based result is
 * used alone.
 */
import { DateTime } from "luxon";
import type { Candidate } from "../core/types";
import { itemDay, pairUp, sameObligation, statedTime, withPreviousIds } from "./identity";
import { NEEDS_REVIEW } from "./materialize";

export interface Reconciled {
  /** What the sync applies. */
  candidates: Candidate[];
  /** Ids of rule-based items the reading didn't confirm: kept as they are, never removed for that. */
  retained: string[];
}

export function reconcileSemantic(rules: Candidate[], semantic: Candidate[]): Reconciled {
  const pairs = pairUp(semantic, rules);
  const pairedRules = new Set(pairs.map(([, j]) => j));
  // Rule-based items a paired reading item also names, that aren't the same obligation as its pair
  // or as each other: separate deliverables the reading reported as one.
  const parts = new Map<number, number[]>(pairs.map(([i, j]) => [i, [j]]));
  rules.forEach((r, j) => {
    if (pairedRules.has(j)) return;
    for (const [i, js] of parts) {
      if (sameObligation(semantic[i], r) > 0 && js.every((k) => sameObligation(rules[k], r) === 0)) {
        js.push(j);
        pairedRules.add(j);
        return;
      }
    }
  });
  const candidates = semantic.flatMap((s, i) => {
    const js = parts.get(i);
    if (!js) return [s];
    if (js.length === 1) return [reconcile(rules[js[0]], s)];
    // Each part keeps its own title and identity; the reading's ids stay with the first.
    return js.map((j, n) => reconcile(rules[j], { ...s, title: rules[j].title, type: rules[j].type, number: rules[j].number, ...(n ? { externalId: rules[j].externalId, previousExternalIds: [] } : {}) }));
  });
  const retained = rules.flatMap((r, j) => (pairedRules.has(j) ? [] : [r.externalId, ...(r.previousExternalIds ?? [])]));
  return { candidates, retained: [...new Set(retained)] };
}

/** One obligation found by both. */
function reconcile(rule: Candidate, s: Candidate): Candidate {
  // Two readings that agree: as sure as the surer one.
  const asRule = () => withPreviousIds({ ...rule, confidence: Math.max(rule.confidence, s.confidence) }, s.externalId, ...(s.previousExternalIds ?? []));
  const asReading = (warning?: string, disagree = false) => {
    const c = withPreviousIds({ ...s, externalId: rule.externalId, previousExternalIds: rule.previousExternalIds, seriesKey: rule.seriesKey ?? s.seriesKey }, s.externalId, ...(s.previousExternalIds ?? []));
    if (disagree) c.confidence = Math.min(c.confidence, NEEDS_REVIEW);
    return warning && !(c.warnings ?? []).includes(warning) ? { ...c, warnings: [...(c.warnings ?? []), warning] } : c;
  };
  if (s.requirement && s.requirement !== "required") return asReading();
  if ((s.intent ?? "new") !== (rule.intent ?? "new")) return asReading(undefined, true);
  const sDay = itemDay(s);
  const rDay = itemDay(rule);
  if (sDay !== rDay) {
    // The reading says the source leaves the date open, or gives another day: it decides, and Review shows the rules' day.
    // A day the rules couldn't find is the reading adding one; any other difference is a disagreement.
    return asReading(sDay && rDay ? `The source also gives ${DateTime.fromISO(rDay).toFormat("LLL d")}.` : undefined, !!rDay);
  }
  const sTime = statedTime(s);
  const rTime = statedTime(rule);
  if (sTime && rTime && sTime !== rTime) return asReading(`The source also gives ${DateTime.fromFormat(rTime, "HH:mm").toFormat("h:mm a")}.`, true);
  if (sTime && !rTime) return asReading();
  return asRule();
}
