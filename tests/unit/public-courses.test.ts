import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { htmlToBlocks, markdownToBlocks } from "../../src/server/adapters/html";
import { extractDeadlines, type TextBlock } from "../../src/server/core/extract";
import { TERM_PRESETS } from "../../src/server/core/terms";

function parse(blocks: TextBlock[]) {
  return extractDeadlines(blocks, {
    reference: DateTime.fromISO("2026-11-27", { zone: "America/Los_Angeles" }),
    timezone: "America/Los_Angeles", term: TERM_PRESETS[0], mode: "document", sourceType: "web", externalIdPrefix: "course",
  }).candidates;
}

describe("public UCSD course formats", () => {
  it("reads a numbered methodology deadline inside a merged lesson cell", () => {
    const { blocks } = htmlToBlocks("<main><table><tr><th>Week<th>Lesson<th>Project<tr><td>6<td colspan=2>Tools (MA 4 due Nov. 9th)</table></main>");
    expect(parse(blocks)).toMatchObject([{ title: "Methodology Assignment 4", dueAt: "2026-11-10T07:59:00Z", allDay: true }]);
  });
  it("uses a matching weekday policy from the methodology schedule header", () => {
    const { blocks } = htmlToBlocks("<table><tr><th>Week<th>Methodology: assignments are due on Mondays at 11:59PM<th>Project<tr><td>9<td>MA 7 (due Nov. 30th)<td></table>");
    expect(parse(blocks)).toMatchObject([{ title: "Methodology Assignment 7", dueAt: "2026-12-01T07:59:00Z", allDay: false }]);
  });
  it("extracts the dated participation row and its header time", () => {
    const { blocks } = htmlToBlocks("<table><tr><th>Week<th>Participation Assignments are due on each Sunday by 11.59pm<tr><td>1<td>PA for Week 1 due on Sunday, Oct 4th</table>");
    expect(parse(blocks)).toMatchObject([{ title: "Participation Assignment 1", dueAt: "2026-10-05T06:59:00Z", allDay: false }]);
  });
  it("keeps a relative late-work policy out of the task list", () => {
    expect(parse([{ text: "Assignments will not be accepted 48 hours after the due date." }])).toEqual([]);
  });
  it("keeps the date parser homework's example email out of its deliverables", () => {
    const { blocks } = markdownToBlocks("# Assignment 06: Date Parser\n\nDue: November 10 at 11:59 PM\n\nYour PM sends you an email at 4:30 pm on Friday afternoon.");
    expect(parse(blocks)).toMatchObject([{ dueAt: "2026-11-11T07:59:00Z" }]);
  });
  it("distinguishes a numbered exam review from the exam and reads a compact time", () => {
    const result = parse([{ text: "Midterm 1 exam review: October 9, 5:00p" }, { text: "Midterm 1 exam: October 13, 8:00a" }]);
    expect(result).toMatchObject([{ title: "Midterm 1", startAt: "2026-10-13T15:00:00Z" }]);
  });
});
