/**
 * Weeks a recurring item skips, as the source states them, in the rules and in a validated AI reading.
 * A stated exclusion removes that occurrence; a holiday or an exam the source doesn't tie to the
 * series never does on its own: that occurrence goes to Review. Dev cases, written for this behaviour;
 * none comes from a held-out course.
 */
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { blocksFromPlainText, extractDeadlines, type TextBlock } from "../../src/server/core/extract";
import { presetByName } from "../../src/server/core/terms";
import type { Candidate } from "../../src/server/core/types";
import type { SourceDocument } from "../../src/server/intelligence/context";
import { materialize } from "../../src/server/intelligence/materialize";
import { validateExtraction } from "../../src/server/intelligence/validate";
import { CONTRACT_VERSION } from "../../src/server/intelligence/versions";

const term = presetByName("Fall 2026")!; // Week 1 starts Mon Sep 28; Veterans Day Nov 11; Thanksgiving Nov 26–27; finals Dec 5–12
const tz = term.timezone;
const TRUST = 0.6;

const rules = (input: string | TextBlock[]) =>
  extractDeadlines(typeof input === "string" ? blocksFromPlainText(input) : input, {
    reference: DateTime.fromISO("2026-09-21", { zone: tz }),
    timezone: tz,
    term,
    mode: "document",
    sourceType: "syllabus_pdf",
    externalIdPrefix: "t",
    sourceLabel: "t",
  }).candidates;
const day = (c: Candidate) => DateTime.fromISO(c.dueAt!, { zone: tz }).toFormat("LLL d");
const added = (cs: Candidate[], prefix: string) => cs.filter((c) => c.title.startsWith(prefix) && c.confidence >= TRUST).map(day);
const held = (cs: Candidate[], prefix: string) => cs.filter((c) => c.title.startsWith(prefix) && c.confidence < TRUST).map(day);

const TUESDAYS = ["Sep 29", "Oct 6", "Oct 13", "Oct 20", "Oct 27", "Nov 3", "Nov 10", "Nov 17", "Nov 24", "Dec 1"];
const THURSDAYS = ["Oct 1", "Oct 8", "Oct 15", "Oct 22", "Oct 29", "Nov 5", "Nov 12", "Nov 19", "Nov 26", "Dec 3"];
const without = (all: string[], ...skip: string[]) => all.filter((d) => !skip.includes(d));

describe("weekly exclusions in the rules", () => {
  it("keeps every occurrence of an optional deadline in Review", () => {
    const cs = rules("Optional homework is due every Tuesday at 9pm.");
    expect(cs.length).toBeGreaterThan(1);
    expect(cs.every(c => c.requirement === "optional")).toBe(true);
  });

  it("retains the condition on a weekly deadline", () => {
    const cs = rules("Homework is due every Tuesday at 9pm only if you miss class.");
    expect(cs.length).toBeGreaterThan(1);
    expect(cs.every(c => c.requirement === "conditional")).toBe(true);
  });

  it("skips the week a series names: “except Week 5”", () => {
    const cs = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm, except Week 5.");
    expect(added(cs, "Homework")).toEqual(without(TUESDAYS, "Oct 27"));
    expect(held(cs, "Homework")).toEqual([]);
  });

  it("skips several weeks named at once, and a week whose own line says there is none", () => {
    const cs = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm, except Weeks 5 and 8.\nWeek 3: No homework this week.");
    expect(added(cs, "Homework")).toEqual(without(TUESDAYS, "Oct 13", "Oct 27", "Nov 17"));
  });

  it("skips “midterm week” only where the source dates the midterm", () => {
    const dated = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm. There is no homework during midterm week.\nMidterm: Thursday, November 5 in class.");
    expect(added(dated, "Homework")).toEqual(without(TUESDAYS, "Nov 3"));
    // Without a date for the midterm, no week is dropped on a guess.
    const undated = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm. There is no homework during midterm week.");
    expect([...added(undated, "Homework"), ...held(undated, "Homework")].sort()).toEqual([...TUESDAYS].sort());
  });

  it("reads week-by-week notes: “Week 4: No homework this week”, “Week 7: Midterm. No homework.”", () => {
    const cs = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm.\nWeek 4: No homework this week.\nWeek 7: Midterm. No homework.");
    expect(added(cs, "Homework")).toEqual(without(TUESDAYS, "Oct 20", "Nov 10"));
    expect(cs.some((c) => /^Homework$/.test(c.title))).toBe(false);
  });

  it("skips a named break on the days it covers, and asks about a day in that week it may not cover", () => {
    const thu = rules("DSC 100 Syllabus\nReading responses are due every Thursday at 11:59pm. No reading response during Thanksgiving break.");
    expect(added(thu, "Reading Response")).toEqual(without(THURSDAYS, "Nov 26"));
    expect(held(thu, "Reading Response")).toEqual([]);
    const tue = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm. No homework during Thanksgiving break.");
    expect(added(tue, "Homework")).toEqual(without(TUESDAYS, "Nov 24"));
    expect(held(tue, "Homework")).toEqual(["Nov 24"]);
    expect(tue.find((c) => day(c) === "Nov 24")!.warnings!.join(" ")).toMatch(/Thanksgiving/);
  });

  it("never drops a week for a holiday or exams the source doesn't tie to the series", () => {
    // Nothing said about Thanksgiving: the Thursday on it is asked about, not removed or assumed.
    const cs = rules("DSC 100 Syllabus\nReading responses are due every Thursday at 11:59pm.\nMidterm: Thursday, November 5 in class.");
    expect(added(cs, "Reading Response")).toEqual(without(THURSDAYS, "Nov 26"));
    expect(held(cs, "Reading Response")).toEqual(["Nov 26"]);
    // A policy about late work is not an exclusion.
    const late = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm. No homework will be accepted late.");
    expect(added(late, "Homework")).toEqual(TUESDAYS);
  });

  it("“no assignments during finals week” leaves the term's weeks alone", () => {
    const cs = rules("DSC 100 Syllabus\nHomework is due every Tuesday at 9pm. No assignments during finals week.");
    expect(added(cs, "Homework")).toEqual(TUESDAYS);
    expect(cs.every((c) => !c.dueAt || DateTime.fromISO(c.dueAt) < DateTime.fromISO("2026-12-05", { zone: tz }))).toBe(true);
  });

  it("keeps a counted series' count and numbering past a skipped week", () => {
    const cs = rules("DSC 100 Syllabus\nThere will be 8 weekly quizzes, every Friday. The first quiz is on Friday, October 2. No quiz in Week 4.");
    const quizzes = cs.filter((c) => /^Quiz \d$/.test(c.title));
    expect(quizzes.map((c) => `${c.title} ${day(c)}`)).toEqual(["Quiz 1 Oct 2", "Quiz 2 Oct 9", "Quiz 3 Oct 16", "Quiz 4 Oct 30", "Quiz 5 Nov 6", "Quiz 6 Nov 13", "Quiz 7 Nov 20", "Quiz 8 Nov 27"]);
    // Quiz 8 lands on the Friday after Thanksgiving, which the term lists as a holiday: asked about.
    expect(quizzes.filter((c) => c.confidence < TRUST).map((c) => c.title)).toEqual(["Quiz 8"]);
  });

  it("follows a listed schedule over the rule: only the homeworks the table lists", () => {
    const header = ["Week", "Date", "Topic", "Due"];
    const row = (cells: string[]): TextBlock => ({ kind: "table_row", text: cells.join(" | "), cells, header });
    const cs = rules([
      { kind: "heading", level: 1, text: "STAT 101 Fall 2026" },
      { kind: "paragraph", text: "Written homework is due every Tuesday at 9pm on Gradescope." },
      { kind: "heading", level: 2, text: "Schedule" },
      row(["1", "Sep 29", "Intro", "Homework 1"]),
      row(["2", "Oct 6", "Sampling", "Homework 2"]),
      row(["3", "Oct 13", "Review; Midterm 1 Thu Oct 15", "No homework"]),
      row(["4", "Oct 20", "Regression", "Homework 3"]),
      row(["5", "Oct 27", "Bootstrap", "Homework 4"]),
      row(["6", "Nov 3", "Tests", "Homework 5"]),
      row(["7", "Nov 10", "Veterans Day (no class Wed)", "Homework 6"]),
      row(["8", "Nov 17", "ANOVA", "Homework 7"]),
      row(["9", "Nov 24", "Thanksgiving", "No homework"]),
      row(["10", "Dec 1", "Review", "Homework 8"]),
    ]);
    const hw = cs.filter((c) => /homework/i.test(c.title));
    expect(hw.map((c) => c.title)).toEqual(["Homework 1", "Homework 2", "Homework 3", "Homework 4", "Homework 5", "Homework 6", "Homework 7", "Homework 8"]);
    expect(hw.every((c) => c.confidence >= TRUST)).toBe(true);
  });
});

describe("weekly exclusions in a validated AI reading", () => {
  const vctx = { timezone: tz, term, reference: DateTime.fromISO("2026-09-25", { zone: tz }) };
  const doc = (text: string): SourceDocument => ({ id: "D1", url: "https://example.edu/course", title: "Course", blocks: text.split("\n").map((t) => ({ text: t, kind: "paragraph" as const })) });
  const series = (quote: string, rule: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id: "hw",
    title: "Homework",
    kind: "homework",
    requirement: "required",
    lifecycle: "scheduled",
    status: "derived",
    precision: "datetime",
    schedule: { type: "recurring", rule: { frequency: "weekly", interval: 1, weekdays: [1], time: "21:00", timeBasis: "stated", holidays: "unknown", ...rule } },
    evidence: [{ document: "D1", quote }],
    ...extra,
  });
  const read = (text: string, obligations: unknown[]) => {
    const src = doc(text);
    const v = validateExtraction({ contractVersion: CONTRACT_VERSION, obligations }, [src], vctx);
    return { v, cands: materialize(v.obligations, { timezone: tz, term, sourceType: "web", externalIdPrefix: "w", documents: [src] }) };
  };

  it("skips a week the quote names", () => {
    const text = "Homework is due every Tuesday at 9pm, except Week 5.";
    const { cands } = read(text, [series(text, { except: [{ week: 5, reason: "Week 5" }] })]);
    expect(added(cands, "Homework")).toEqual(without(TUESDAYS, "Oct 27"));
    expect(held(cands, "Homework")).toEqual([]);
  });

  it("skips midterm week where the reading's own midterm is dated in the source", () => {
    const text = "Homework is due every Tuesday at 9pm. There is no homework during midterm week.\nMidterm: Thursday, November 5 in class.";
    const midterm = { id: "m", title: "Midterm", kind: "midterm", requirement: "required", lifecycle: "scheduled", status: "explicit", precision: "date", schedule: { type: "point", due: { date: "2026-11-05", time: null, timeBasis: "none" } }, evidence: [{ document: "D1", quote: "Midterm: Thursday, November 5 in class." }] };
    const quote = "Homework is due every Tuesday at 9pm. There is no homework during midterm week.";
    const { cands } = read(text, [series(quote, { except: [{ week: 6, reason: "midterm week" }] }), midterm]);
    expect(added(cands, "Homework")).toEqual(without(TUESDAYS, "Nov 3"));
    expect(held(cands, "Homework")).toEqual([]);
  });

  it("asks about a week the model skips that the source doesn't place", () => {
    // Midterm week, but the source never dates the midterm: the model's week is a guess.
    const text = "Homework is due every Tuesday at 9pm. There is no homework during midterm week.";
    const { v, cands } = read(text, [series(text, { except: [{ week: 6, reason: "midterm week" }] })]);
    expect(v.issues.map((i) => i.code)).toContain("skip_unsupported");
    expect(added(cands, "Homework")).toEqual(without(TUESDAYS, "Nov 3"));
    expect(held(cands, "Homework")).toEqual(["Nov 3"]);
    // A skip the quote doesn't mention at all: kept, and asked about.
    const plain = "Homework is due every Tuesday at 9pm.";
    const r = read(plain, [series(plain, { except: [{ week: 4 }] })]);
    expect(held(r.cands, "Homework")).toEqual(["Oct 20"]);
    expect(added(r.cands, "Homework")).toEqual(without(TUESDAYS, "Oct 20"));
  });

  it("skips a break on the days it covers, and asks about the rest of that week", () => {
    const thu = "Reading responses are due every Thursday at 11:59pm. No reading response during Thanksgiving break.";
    const rr = (rule: Record<string, unknown>) => series(thu, { weekdays: [3], time: "23:59", ...rule }, { id: "rr", title: "Reading Response", kind: "assignment" });
    // Said as "holidays: skip" or as the week: either way only the Thursday on the holiday goes.
    for (const rule of [{ holidays: "skip" }, { except: [{ week: 9, reason: "Thanksgiving break" }] }]) {
      const { cands } = read(thu, [rr(rule)]);
      expect(added(cands, "Reading Response")).toEqual(without(THURSDAYS, "Nov 26"));
      expect(held(cands, "Reading Response")).toEqual([]);
    }
    // A Tuesday that week isn't on the holiday the term lists: the source may or may not mean it.
    const tue = "Homework is due every Tuesday at 9pm. No homework during Thanksgiving break.";
    const { cands } = read(tue, [series(tue, { except: [{ week: 9, reason: "Thanksgiving break" }] })]);
    expect(held(cands, "Homework")).toEqual(["Nov 24"]);
    expect(added(cands, "Homework")).toEqual(without(TUESDAYS, "Nov 24"));
  });

  it("doesn't skip holidays the source says nothing about", () => {
    const text = "Reading responses are due every Thursday at 11:59pm.";
    const { v, cands } = read(text, [series(text, { weekdays: [3], time: "23:59", holidays: "skip" }, { id: "rr", title: "Reading Response", kind: "assignment" })]);
    expect(v.issues.map((i) => i.code)).toContain("skip_unsupported");
    expect(added(cands, "Reading Response")).toEqual(without(THURSDAYS, "Nov 26"));
    expect(held(cands, "Reading Response")).toEqual(["Nov 26"]);
  });

  it("applies several exclusions and a cancelled occurrence together", () => {
    const text = "Homework is due every Tuesday at 9pm, except Weeks 5 and 8. Homework 3 is cancelled.";
    const { cands } = read(text, [series(text, { numbering: { template: "Homework {n}", start: 1 }, except: [{ week: 5 }, { week: 8 }], changes: [{ ordinal: 3, cancelled: true }] })]);
    const hw = cands.filter((c) => c.title.startsWith("Homework"));
    // Week 5 and 8 have none; the third one is cancelled at the source, not just left out.
    expect(hw.filter((c) => c.intent !== "cancellation").map(day)).toEqual(without(TUESDAYS, "Oct 13", "Oct 27", "Nov 17"));
    expect(hw.filter((c) => c.intent === "cancellation").map((c) => c.title)).toEqual(["Homework 3"]);
  });

  it("doesn't cancel an occurrence on the model's word alone", () => {
    const text = "Homework is due every Tuesday at 9pm.";
    const { v, cands } = read(text, [series(text, { numbering: { template: "Homework {n}", start: 1 }, changes: [{ ordinal: 3, cancelled: true }] })]);
    expect(v.issues.map((i) => i.code)).toContain("change_unsupported");
    expect(cands.some((c) => c.intent === "cancellation")).toBe(false);
    expect(cands.find((c) => c.title === "Homework 3")!.confidence).toBeLessThan(TRUST);
  });

  it("keeps a one-off item the model calls cancelled when the quote doesn't say so", () => {
    const text = "Project 2 is due Friday, November 13 at 5:00 PM.";
    const p2 = { id: "p2", title: "Project 2", kind: "project", requirement: "required", lifecycle: "cancelled", status: "explicit", precision: "datetime", schedule: { type: "point", due: { date: "2026-11-13", time: "17:00", timeBasis: "stated" } }, evidence: [{ document: "D1", quote: text }] };
    const { v, cands } = read(text, [p2]);
    expect(v.issues.map((i) => i.code)).toContain("cancellation_unsupported");
    expect(cands[0].intent).not.toBe("cancellation");
    expect(cands[0].confidence).toBeLessThan(TRUST);
  });
});
