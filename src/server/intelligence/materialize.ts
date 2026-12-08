/**
 * Validated obligations → Candidates for the ingest engine. All date arithmetic happens here, in
 * deterministic code: academic weeks, finals week, recurrence (core/recurrence.ts) and relative
 * dates. A candidate's confidence says what code could establish, as a rule-based one's does: a date
 * its quote states, or one worked out from a stated, bounded rule, is added like any other source's;
 * what validation flagged (optional, conditional, tentative, unresolved, outside the term, contradicted)
 * and what code couldn't pin down (a week, an open-ended series, a holiday) stays below any auto-import
 * threshold and goes to Review.
 */
import { DateTime } from "luxon";
import { finalsWindow, toIso, weekWindow, type DateContext } from "../core/dates";
import { extractNumber, normalizeTitle } from "../core/normalize";
import { expandRecurrence } from "../core/recurrence";
import type { Candidate, DateStatus, SourceType } from "../core/types";
import { EXAM_TYPES } from "../core/types";
import type { Point } from "./contract";
import type { SourceDocument } from "./context";
import type { ValidatedObligation } from "./validate";
import { dedupeReading } from "./identity";

export interface MaterializeContext {
  timezone: string;
  term?: DateContext["term"];
  sourceType: SourceType;
  /** Makes external ids stable for this source. */
  externalIdPrefix: string;
  course?: Candidate["course"];
  sourceLabel?: string;
  documents: SourceDocument[];
}

/** The most a reading's item gets: a stated date and time it quotes. */
export const SEMANTIC_MAX_CONFIDENCE = 0.9;
/** Below any auto-import threshold a student can choose: the item goes to Review. */
export const NEEDS_REVIEW = 0.45;

function at(p: Point, zone: string, exam: boolean): { at: DateTime; allDay: boolean } {
  const day = DateTime.fromISO(p.date, { zone });
  if (p.time) {
    const [h, m] = p.time.split(":").map(Number);
    return { at: day.set({ hour: h, minute: m }), allDay: false };
  }
  // No time stated: an exam sits at the start of its day, other work at the end (the app's all-day convention).
  return { at: exam ? day.startOf("day") : day.set({ hour: 23, minute: 59 }), allDay: true };
}

/** Only inflect known assignment nouns. Keep proper names and source evidence intact. */
function occurrenceTitle(title: string): string {
  return title.replace(/\b(quizzes|assignments|labs|projects|reports|reflections|worksheets|exercises|essays|papers|readings|exams|tests|discussions|posts|sets)$/i, (noun) => {
    return noun.toLowerCase() === "quizzes" ? noun.slice(0, -3) : noun.slice(0, -1);
  });
}

export function materialize(items: ValidatedObligation[], ctx: MaterializeContext): Candidate[] {
  const zone = ctx.timezone;
  const docs = new Map(ctx.documents.map((d) => [d.id, d]));
  const out: Candidate[] = [];
  const byId = new Map<string, Candidate[]>();

  const base = (o: ValidatedObligation) => {
    const first = docs.get(o.evidence[0].document);
    const evidence = o.evidence.map((e) => e.quote.trim()).join(" · ").slice(0, 2000);
    return {
      sourceType: ctx.sourceType,
      course: ctx.course ?? undefined,
      type: o.kind,
      number: o.number ?? extractNumber(o.title),
      timezone: zone,
      evidence,
      evidenceLocation: { url: first?.url ?? undefined, document: first?.path ?? first?.title ?? undefined, section: o.evidence[0].section ?? undefined },
      evidenceAt: first?.lastModified ?? null,
      sourceUrl: first?.url ?? null,
      sourceLabel: ctx.sourceLabel,
      requirement: o.requirement,
      condition: o.condition ?? null,
      extractor: "semantic" as const,
      releaseAt: o.release ? toIso(at(o.release, zone, false).at) : null,
      lateDueAt: o.late ? toIso(at(o.late, zone, false).at) : null,
      ...(o.late && at(o.late, zone, false).allDay && { lateAllDay: true }),
      intent: o.lifecycle === "cancelled" ? ("cancellation" as const) : o.change ? (o.change.kind === "cancellation" ? ("cancellation" as const) : ("change" as const)) : undefined,
    };
  };
  const confidence = (o: ValidatedObligation, status: DateStatus) => {
    // A stated day and time; a stated day (kept date-only); a day or week the term calendar places from what
    // the source states. No date at all is left to a person.
    let c = status === "confirmed" ? 0.9 : status === "time_assumed" ? 0.85 : status === "derived" || status === "week_only" ? 0.8 : 0.3;
    if (o.review) c = Math.min(c, NEEDS_REVIEW);
    return Math.max(0.1, Math.min(SEMANTIC_MAX_CONFIDENCE, Number(c.toFixed(2))));
  };
  const push = (o: ValidatedObligation, c: Candidate) => {
    out.push(c);
    byId.set(o.id, [...(byId.get(o.id) ?? []), c]);
  };
  const key = (o: ValidatedObligation) => `${ctx.externalIdPrefix}:sem:${normalizeTitle(o.title)}`;
  const holidays = new Map((ctx.term?.holidays ?? []).map((h) => [h.date, h.name]));

  // Relative items last: they need their target's dates.
  const ordered = [...items.filter((o) => o.schedule.type !== "relative"), ...items.filter((o) => o.schedule.type === "relative")];
  for (const o of ordered) {
    const exam = EXAM_TYPES.includes(o.kind);
    const s = o.schedule;
    const warnings = [...o.notes];
    if (o.requirement === "optional") warnings.unshift("Optional.");
    if (o.requirement === "conditional") warnings.unshift(o.condition ? `Only if: ${o.condition}` : "Only applies in some cases.");
    if (o.lifecycle === "tentative") warnings.push("Date may change.");
    const b = base(o);
    if (s.type === "point") {
      const due = at(s.due, zone, exam);
      const end = s.end ? at(s.end, zone, exam) : null;
      const status: DateStatus = due.allDay ? "time_assumed" : "confirmed";
      push(o, { ...b, externalId: key(o), title: o.title, dueAt: toIso(due.at), startAt: exam && !due.allDay ? toIso(due.at) : null, endAt: end && !end.allDay ? toIso(end.at) : null, allDay: due.allDay, dateStatus: status, confidence: confidence(o, status), warnings });
      continue;
    }
    if (s.type === "window") {
      const opens = at(s.opens, zone, true);
      const closes = s.closes.time ? at(s.closes, zone, false) : { at: DateTime.fromISO(s.closes.date, { zone }).set({ hour: 23, minute: 59 }), allDay: true };
      // A window keeps both ends: never collapsed into one date.
      const status: DateStatus = closes.allDay ? "time_assumed" : "confirmed";
      push(o, { ...b, externalId: key(o), title: o.title, startAt: toIso(opens.at), endAt: toIso(closes.at), dueAt: toIso(closes.at), allDay: closes.allDay, dateStatus: status, confidence: confidence(o, status), warnings });
      continue;
    }
    if (s.type === "week" || s.type === "finals") {
      const window = s.type === "week" ? weekWindow(s.week, { reference: DateTime.now(), timezone: zone, term: ctx.term }) : finalsWindow({ reference: DateTime.now(), timezone: zone, term: ctx.term });
      if (!window) {
        push(o, { ...b, externalId: key(o), title: o.title, dateStatus: "tbd", allDay: true, confidence: confidence(o, "tbd"), warnings: [...warnings, "Needs the term's week dates."] });
        continue;
      }
      if (s.type === "week" && s.weekday != null) {
        const day = window.start.plus({ days: s.weekday });
        const due = at({ date: day.toISODate()!, time: s.time ?? null, timeBasis: s.timeBasis }, zone, exam);
        push(o, { ...b, externalId: key(o), title: o.title, dueAt: toIso(due.at), startAt: exam && !due.allDay ? toIso(due.at) : null, allDay: due.allDay, dateStatus: "derived", confidence: confidence(o, "derived"), warnings });
        continue;
      }
      push(o, { ...b, externalId: key(o), title: o.title, startAt: toIso(window.start), endAt: toIso(window.end), allDay: true, dateStatus: "week_only", confidence: confidence(o, "week_only"), warnings });
      continue;
    }
    if (s.type === "recurring") {
      const r = s.rule;
      const x = expandRecurrence(
        { frequency: r.frequency, interval: r.interval, weekdays: r.weekdays, time: r.time, durationMinutes: r.durationMinutes, firstDate: r.firstDate, firstWeek: r.firstWeek, lastDate: r.lastDate, lastWeek: r.lastWeek, count: r.count, numbering: r.numbering, except: r.except, changes: r.changes, holidays: r.holidays },
        { timezone: zone, term: ctx.term },
      );
      const seriesKey = `${normalizeTitle(o.title)}:sem-series`;
      if (!x.occurrences.length) {
        push(o, { ...b, externalId: `${key(o)}:series`, title: o.title, dateStatus: "tbd", allDay: true, seriesKey, confidence: confidence(o, "tbd"), warnings: [...warnings, ...x.issues.slice(0, 2)] });
        continue;
      }
      for (const occ of x.occurrences) {
        const title = r.numbering && occ.number != null ? r.numbering.template.replace("{n}", String(occ.number)) : `${occurrenceTitle(o.title)} (${occ.at.toFormat("LLL d")})`;
        const allDay = !occ.hasTime;
        const due = allDay && exam ? occ.at.startOf("day") : occ.at;
        const status: DateStatus = occ.basis === "explicit" ? (allDay ? "time_assumed" : "confirmed") : "derived";
        const w = [...warnings, ...occ.notes];
        if (x.endFrom === "term") w.push("The source doesn't say when this series ends.");
        // A skip, move or cancellation the reading reported for this occurrence but the quotes don't show.
        const doubt = (o.unconfirmed ?? []).some((u) => (u.date && u.date === occ.originalDate) || (u.week != null && u.week === occ.week) || (u.ordinal != null && u.ordinal === occ.ordinal));
        if (doubt) w.push("The source may skip or move this one.");
        push(o, {
          ...b,
          externalId: `${key(o)}:${occ.key}`,
          title,
          number: occ.number != null ? String(occ.number) : b.number,
          dueAt: toIso(due),
          startAt: exam && !allDay ? toIso(occ.at) : null,
          endAt: occ.end ? toIso(occ.end) : null,
          allDay,
          dateStatus: status,
          seriesKey,
          intent: occ.state === "cancelled" ? "cancellation" : b.intent,
          // Bounded by the source, or by the term's weeks when it gives no end: sure like any derived day.
          confidence: doubt ? Math.min(confidence(o, status), NEEDS_REVIEW) : confidence(o, occ.state === "holiday" ? "tbd" : status),
          warnings: w,
        });
      }
      continue;
    }
    if (s.type === "relative") {
      const targets = byId.get(s.to) ?? [];
      const dated = targets.filter((t) => t.dueAt);
      if (!dated.length) {
        push(o, { ...b, externalId: key(o), title: o.title, dateStatus: "tbd", allDay: true, confidence: confidence(o, "tbd"), warnings: [...warnings, "Date depends on another item."] });
        continue;
      }
      // One per target occurrence: "the redemption quiz is the week after each quiz".
      dated.forEach((t, i) => {
        const day = DateTime.fromISO(t.dueAt!, { zone }).plus({ days: s.offsetDays });
        const due = at({ date: day.toISODate()!, time: s.time ?? null, timeBasis: s.timeBasis }, zone, exam);
        const n = t.number ?? String(i + 1);
        const one = {
          ...b,
          externalId: `${key(o)}:${t.number ? `n${t.number}` : day.toISODate()}`,
          title: dated.length > 1 ? `${o.title} ${n}` : o.title,
          number: dated.length > 1 ? n : b.number,
          seriesKey: dated.length > 1 ? `${normalizeTitle(o.title)}:sem-relative` : null,
        };
        // A date worked out here that lands on a holiday isn't one the source gives: left open for review.
        const holiday = holidays.get(day.toISODate()!);
        if (holiday) {
          push(o, { ...one, dateStatus: "tbd", allDay: true, confidence: confidence(o, "tbd"), warnings: [...warnings, `Would fall on ${holiday}.`] });
          return;
        }
        // No surer than the date it is counted from.
        push(o, { ...one, dueAt: toIso(due.at), startAt: exam && !due.allDay ? toIso(due.at) : null, allDay: due.allDay, dateStatus: "derived", confidence: Math.min(confidence(o, "derived"), t.confidence), warnings });
      });
      continue;
    }
    push(o, { ...b, externalId: key(o), title: o.title, dateStatus: "tbd", allDay: true, confidence: confidence(o, "tbd"), warnings });
  }
  // A date on a holiday needs a person to check it, whatever produced it.
  for (const c of out) {
    const day = c.dueAt ? DateTime.fromISO(c.dueAt, { zone }).toISODate() : null;
    const name = day ? holidays.get(day) : undefined;
    if (name && !(c.warnings ?? []).some((w) => w.includes(name))) {
      c.warnings = [...(c.warnings ?? []), `Falls on ${name}.`];
      c.confidence = Math.min(c.confidence, 0.35);
    }
  }
  // The same obligation reported twice (a series occurrence that is also listed by name) is one item.
  return dedupeReading(out);
}
