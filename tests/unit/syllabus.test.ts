import { readFileSync } from "node:fs";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { extractSyllabus, findTesseract, readPdf } from "../../src/server/adapters/syllabus";
import { blocksFromPlainText } from "../../src/server/core/extract";
import { demoTerm } from "../../src/server/demo/samples";
import { TERM_PRESETS } from "../../src/server/core/terms";

const REF = new Date("2026-11-26T20:00:00Z");
const term = demoTerm(REF);
const ctx = { reference: DateTime.fromISO(term.startDate, { zone: term.timezone }), timezone: term.timezone, term, sourceType: "syllabus_pdf" as const, fileLabel: "SAMPLE.pdf" };

function byTitle(cands: ReturnType<typeof extractSyllabus>["candidates"]) {
  return Object.fromEntries(cands.map((c) => [c.title, c]));
}

describe("syllabus PDF (text layer)", async () => {
  const pdf = await readPdf(readFileSync("tests/fixtures/samples/syllabus.pdf"));
  const r = extractSyllabus(pdf.blocks, ctx);
  const t = byTitle(r.candidates);

  it("reads text pages without OCR and keeps page numbers", () => {
    expect(pdf.textPages).toBe(1);
    expect(pdf.ocrPages).toEqual([]);
    expect(r.candidates.every((c) => (c.evidenceLocation as { page?: number }).page === 1)).toBe(true);
  });
  it("detects course code and name", () => {
    expect(r.meta.courseCode).toBe("DEMO 101");
    expect(r.meta.courseName).toBe("Introduction to Data Tools");
  });
  it("parses schedule table rows with explicit dates", () => {
    expect(t["Homework 1"]).toMatchObject({ dateStatus: "confirmed", dueAt: "2026-10-21T06:59:00Z" });
    expect(t["Homework 4"].dueAt).toBe("2026-12-02T07:59:00Z");
    expect(t["Lab 1"].dueAt).toBe("2026-11-07T01:00:00Z"); // Fri 5 PM PST
  });
  it("keeps 'Week 5' items as week-only (no invented date)", () => {
    expect(t["Project Proposal"]).toMatchObject({ dateStatus: "week_only", dueAt: null, dateText: "Week 5" });
    expect(t["Project Proposal"].startAt).toBe("2026-11-09T08:00:00Z");
  });
  it("leaves unconfirmed exam dates as TBD and finals-week exams as a window", () => {
    expect(t["Exam 2"]).toMatchObject({ dateStatus: "tbd", dueAt: null });
    expect(t["Final Exam"]).toMatchObject({ dateStatus: "week_only", dueAt: null });
  });
  it("captures exam times and late deadlines", () => {
    expect(t["Midterm Exam"]).toMatchObject({ startAt: "2026-11-13T01:00:00Z", endAt: "2026-11-13T02:20:00Z", type: "midterm" });
    expect(t["Final Project"]).toMatchObject({ dueAt: "2026-12-19T07:59:00Z", lateDueAt: "2026-12-22T07:59:00Z" });
  });
  it("expands 'every Sunday' into a series across the term's weeks, with a holiday left to the student", () => {
    const series = r.candidates.filter((c) => c.seriesKey);
    expect(series.length).toBe(10);
    const holidays = new Set((term.holidays ?? []).map((h) => h.date));
    for (const c of series) {
      const day = DateTime.fromISO(c.dueAt!, { zone: term.timezone }).toISODate()!;
      expect(c.confidence).toBe(holidays.has(day) ? 0.4 : 0.8);
    }
  });
  it("re-reading the same PDF yields identical external ids (idempotent imports)", async () => {
    const again = extractSyllabus((await readPdf(readFileSync("tests/fixtures/samples/syllabus.pdf"))).blocks, ctx);
    expect(again.candidates.map((c) => c.externalId)).toEqual(r.candidates.map((c) => c.externalId));
  });
});

describe("assignment tables with separate date columns", () => {
  function read(header: string[], cells: string[]) {
    return extractSyllabus([{ kind: "table_row", header, cells, text: cells.join(" | ") }], ctx).candidates;
  }

  it("reads the submission day and time even when a release appears first", () => {
    const rows = read(["Assignment", "Release date", "Release time", "Due date", "Due time"],
      ["Homework 4", "Oct 12, 2026", "8 AM", "Oct 19, 2026", "5 PM"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Homework 4", dueAt: "2026-10-20T00:00:00Z", allDay: false });
    expect(rows[0].evidence).toContain("Oct 19, 2026");
    expect(rows[0].evidence).toContain("5 PM");
  });

  it("keeps a date-only deadline when the only clock belongs to the release", () => {
    const [row] = read(["Assignment", "Due date", "Release time"], ["Homework 4", "Oct 19, 2026", "8 AM"]);
    expect(row).toMatchObject({ dateStatus: "time_assumed", allDay: true });
  });

  it.each(["TBD", "TBD (was Oct 18)", ""])("keeps an unfilled due date in Review (%j)", (due) => {
    const [row] = read(["Assignment", "Assigned date", "Due date"], ["Homework 4", "Oct 12, 2026", due]);
    expect(row).toMatchObject({ dueAt: null, dateStatus: "tbd" });
  });

  it("reads an explicit 24-hour due time", () => {
    const [row] = read(["Title", "Deadline", "Due time"], ["Homework 4", "Oct 19, 2026", "17:30"]);
    expect(row).toMatchObject({ dueAt: "2026-10-20T00:30:00Z", allDay: false });
  });

  it("preserves week-only deadlines in a due-date column", () => {
    const [row] = read(["Assignment", "Release date", "Due date"], ["Homework 4", "Oct 12, 2026", "Week 5"]);
    expect(row).toMatchObject({ dueAt: null, dateStatus: "week_only", dateText: "Week 5" });
  });
});

describe("scanned syllabus PDF (OCR)", async () => {
  const hasOcr = !!(await findTesseract());
  it.skipIf(!hasOcr)("OCRs image-only pages and extracts the same deadlines", async () => {
    const pdf = await readPdf(readFileSync("tests/fixtures/samples/syllabus-scanned.pdf"));
    expect(pdf.ocrPages).toEqual([1]);
    const t = byTitle(extractSyllabus(pdf.blocks, ctx).candidates);
    expect(t["Homework 1"].dueAt).toBe("2026-10-21T06:59:00Z");
    expect(t["Final Project"].lateDueAt).toBe("2026-12-22T07:59:00Z");
    expect(t["Exam 2"].dateStatus).toBe("tbd");
  });
  it("rejects files that are not PDFs", async () => {
    await expect(readPdf(new TextEncoder().encode("not a pdf"))).rejects.toThrow(/Could not open PDF/);
  });
});

describe("pasted syllabus text (UCSD Fall 2026 term)", () => {
  const fa26 = TERM_PRESETS[0];
  const text = `DSC 190: Tools of the Trade (Fall 2026)
Assignment 07 due Tuesday, November 17 at 11:59 PM
Final Project due Wednesday, December 9 (Late Deadline: Thursday, December 10)
Quiz 5 in Week 6 discussion
Presentation: Week 10 Thursday`;
  const r = extractSyllabus(blocksFromPlainText(text, undefined, { mergeWrapped: true }), {
    reference: DateTime.fromISO("2026-09-24", { zone: fa26.timezone }),
    timezone: fa26.timezone,
    term: fa26,
    sourceType: "syllabus_text",
    fileLabel: "pasted",
  });
  const t = byTitle(r.candidates);
  it("resolves dates without years to the term's year", () => {
    expect(t["Assignment 07"].dueAt).toBe("2026-11-18T07:59:00Z");
    expect(t["Final Project"]).toMatchObject({ dueAt: "2026-12-10T07:59:00Z", lateDueAt: "2026-12-11T07:59:00Z", dateStatus: "time_assumed" });
  });
  it("maps 'Week 10 Thursday' using the UCSD week-1 Monday", () => {
    expect(t["Presentation"]).toMatchObject({ dateStatus: "derived", dueAt: "2026-12-04T07:59:00Z" });
    expect(t["Quiz 5"]).toMatchObject({ dateStatus: "week_only" });
  });
  it("detects the term from the text", () => {
    expect(r.meta.termName).toBe("Fall 2026");
  });
});

describe("schedule rows whose table structure the PDF lost", () => {
  const fa26 = TERM_PRESETS[0];
  const read = (text: string) =>
    byTitle(
      extractSyllabus(blocksFromPlainText(text, undefined, { mergeWrapped: true }), {
        reference: DateTime.fromISO("2026-09-24", { zone: fa26.timezone }),
        timezone: fa26.timezone,
        term: fa26,
        sourceType: "syllabus_pdf",
        fileLabel: "schedule.pdf",
      }).candidates,
    );

  it("never reads a week number in front of a date as a time", () => {
    const t = read("12 Monday, 11/9 Worksheet11\n14 11/30 Review 12/4 Exam 3 (slidesets 1-13)");
    expect(t["Worksheet11"]).toMatchObject({ dateStatus: "time_assumed", allDay: true });
    expect(DateTime.fromISO(t["Worksheet11"].dueAt!, { zone: fa26.timezone }).toISODate()).toBe("2026-11-09");
    expect(t["Exam 3"].allDay).toBe(true);
  });

  it("keeps a stated time", () => {
    const t = read("Homework 3 due Monday 10/26 at 10\nQuiz 2 on 10/26 10am\nExam 1: 9/22 from 3:00PM to 4:15PM");
    expect([t["Homework 3"], t["Quiz 2"], t["Exam 1"]].every((c) => c.allDay === false && c.dateStatus === "confirmed")).toBe(true);
  });

  it("reads an item written on a day line, and keeps that day to it", () => {
    const t = read("Wednesday, 10/14 HW7\n13 Monday, 11/16 Worksheet12 Monday, 11/16 Project 2");
    expect(DateTime.fromISO(t["HW7"].dueAt!, { zone: fa26.timezone }).toISODate()).toBe("2026-10-14");
    expect(DateTime.fromISO(t["Project 2"].dueAt!, { zone: fa26.timezone }).toISODate()).toBe("2026-11-16");
  });

  it("reads a lab report as one item, not a lab and a report", () => {
    const t = read("Problem Set 9 due Friday, December 11, 2026 at 5:00 PM. Lab report 5 due December 10, 2026.");
    expect(Object.keys(t).sort()).toEqual(["Lab Report 5", "Problem Set 9"]);
    expect(DateTime.fromISO(t["Lab Report 5"].dueAt!, { zone: fa26.timezone }).toISODate()).toBe("2026-12-10");
    expect(t["Lab Report 5"].allDay).toBe(true);
  });

  it("does not take an instruction to hand work in for a deadline", () => {
    expect(Object.keys(read("Week 11\nTurn in worksheets, homeworks and projects on Canvas."))).toEqual([]);
  });

  it("never reads the date in a merged week-and-date cell as a week number", () => {
    const blocks = [
      { kind: "table_row" as const, text: "11/23 Thanksgiving Week", cells: ["11/23 Thanksgiving Week", ""], header: ["Wk Date", "Topics"] },
      { kind: "paragraph" as const, text: "Reading reflection due by the end of the week." },
    ];
    const r = extractSyllabus(blocks, { reference: DateTime.fromISO("2026-09-24", { zone: fa26.timezone }), timezone: fa26.timezone, term: fa26, sourceType: "syllabus_pdf", fileLabel: "schedule.pdf" });
    expect(r.candidates.filter((c) => c.dateStatus === "week_only")).toEqual([]);
  });

  it("trusts neither day when a document lists one numbered item on two", () => {
    const r = extractSyllabus(blocksFromPlainText("10/30 Exam 2 (slidesets 1–9) 11 11/2 Lecture 11: Tuples\nFriday, 10/30: Exam 2", undefined, { mergeWrapped: false }), { reference: DateTime.fromISO("2026-09-24", { zone: fa26.timezone }), timezone: fa26.timezone, term: fa26, sourceType: "syllabus_pdf", fileLabel: "schedule.pdf" });
    const exams = r.candidates.filter((c) => c.title === "Exam 2");
    expect(exams.length).toBe(2);
    expect(exams.every((c) => c.confidence <= 0.5 && c.warnings?.some((w) => /^Also listed for /.test(w)))).toBe(true);
  });

  it("keeps a date that follows an item number ('Review 12/4')", () => {
    const t = read("Review 12/4 Exam 3");
    expect(DateTime.fromISO(t["Exam 3"].dueAt!, { zone: fa26.timezone }).toISODate()).toBe("2026-12-04");
  });
});
