/**
 * A semantic reading and the rule-based result for the same unstructured source (a course website,
 * repository or syllabus), reconciled with the reading first:
 *
 * - The reading decides which obligations the sync applies. Rule-based items are not added next to
 *   it, so a deadline the two name differently ("MA 1", "Methodology Assignment 1") is one item.
 * - Where both found the same obligation (identity.ts), it keeps the rule-based identity, so the
 *   student's task stays one task. When the two agree, or the rules know more (a stated time the
 *   reading didn't quote), the rule-based item is used as it is. When the reading adds something
 *   (a time, a different day, optional or conditional work), the reading's item is used, under the
 *   rule-based identity, and like every semantic item it goes through Review.
 * - Rule-based items the reading didn't confirm are returned as retained: they create nothing, and
 *   they are not evidence that an existing task was removed.
 *
 * Only a successful, complete reading reaches this function; otherwise the rule-based result is
 * used alone.
 */
import { DateTime } from "luxon";
import type { Candidate } from "../core/types";
import { itemDay, pairUp, statedTime, withPreviousIds } from "./identity";

export interface Reconciled {
  /** What the sync applies. */
  candidates: Candidate[];
  /** Ids of rule-based items the reading didn't confirm: kept as they are, never removed for that. */
  retained: string[];
}

export function reconcileSemantic(rules: Candidate[], semantic: Candidate[]): Reconciled {
  const pairs = pairUp(semantic, rules);
  const ruleFor = new Map(pairs);
  const pairedRules = new Set(pairs.map(([, j]) => j));
  const candidates = semantic.map((s, i) => {
    const j = ruleFor.get(i);
    return j === undefined ? s : reconcile(rules[j], s);
  });
  const retained = rules.flatMap((r, j) => (pairedRules.has(j) ? [] : [r.externalId, ...(r.previousExternalIds ?? [])]));
  return { candidates, retained: [...new Set(retained)] };
}

/** One obligation found by both. */
function reconcile(rule: Candidate, s: Candidate): Candidate {
  const asRule = () => withPreviousIds(rule, s.externalId, ...(s.previousExternalIds ?? []));
  const asReading = (warning?: string) => {
    const c = withPreviousIds({ ...s, externalId: rule.externalId, previousExternalIds: rule.previousExternalIds, seriesKey: rule.seriesKey ?? s.seriesKey }, s.externalId, ...(s.previousExternalIds ?? []));
    return warning && !(c.warnings ?? []).includes(warning) ? { ...c, warnings: [...(c.warnings ?? []), warning] } : c;
  };
  if ((s.requirement && s.requirement !== "required") || (s.intent ?? "new") !== (rule.intent ?? "new")) return asReading();
  const sDay = itemDay(s);
  const rDay = itemDay(rule);
  if (sDay !== rDay) {
    // The reading says the source leaves the date open, or gives another day: it decides, and Review shows the rules' day.
    return asReading(sDay && rDay ? `The source also gives ${DateTime.fromISO(rDay).toFormat("LLL d")}.` : undefined);
  }
  const sTime = statedTime(s);
  const rTime = statedTime(rule);
  if (sTime && rTime && sTime !== rTime) return asReading(`The source also gives ${DateTime.fromFormat(rTime, "HH:mm").toFormat("h:mm a")}.`);
  if (sTime && !rTime) return asReading();
  return asRule();
}
