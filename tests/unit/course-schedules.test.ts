import { DateTime } from "luxon";
import { expect, it } from "vitest";
import { htmlToBlocks } from "@/server/adapters/html";
import { extractDeadlines, type TextBlock } from "@/server/core/extract";
import { presetByName } from "@/server/core/terms";

const term = presetByName("Fall 2026")!;
const context = {
  reference: DateTime.fromISO("2026-09-21", { zone: term.timezone }),
  timezone: term.timezone, term, mode: "document" as const, sourceType: "web" as const, externalIdPrefix: "course",
};
function read(input: TextBlock[] | string) {
  return extractDeadlines(typeof input === "string" ? [{ kind: "paragraph", text: input }] : input, context).candidates;
}
function row(header: string[], cells: string[]): TextBlock {
  return { kind: "table_row", header, cells, text: cells.join(" | ") };
}

it("reads the exam's dated time range in Notes, without moving the homework", () => {
  const cs = read([row(["Date", "Exam", "Homework", "Notes"], ["Oct 13", "Midterm 2", "Homework 4", "Thurs. Oct. 15 6:00 pm–7:30 pm"])]);
  expect(cs.find(c => c.type === "midterm")).toMatchObject({ startAt: "2026-10-16T01:00:00Z", endAt: "2026-10-16T02:30:00Z", allDay: false });
  expect(cs.find(c => c.type === "homework")?.dueAt).toBe("2026-10-14T06:59:00Z");
  const [exam] = read([row(["Date", "Exam", "Notes"], ["Oct 13", "Midterm 2", "Office hours Oct 15 6pm"])]);
  expect(exam.dueAt).toBe("2026-10-13T07:00:00Z");
});
it("preserves a shared HTML date across exactly the rows it spans", () => {
  const { blocks } = htmlToBlocks('<table><thead><tr><th>Date</th><th>Work due</th></tr></thead><tbody><tr><td rowspan="2">Oct 19</td><td>Homework 1</td></tr><tr><td>Lab 2</td></tr><tr><td>Oct 20</td><td>Quiz 3</td></tr></tbody></table>');
  const cs = read(blocks);
  expect(cs.map(c => [c.title, c.dueAt])).toEqual([
    ["Homework 1", "2026-10-20T06:59:00Z"], ["Lab 2", "2026-10-20T06:59:00Z"], ["Quiz 3", "2026-10-21T06:59:00Z"],
  ]);
});
it("keeps a deadline relative to the student's next section out of the calendar", () => {
  const cs = read([row(["Date", "Work due"], ["Oct 13", "Lab report 2 due 15 minutes before the next lab."])]);
  expect(cs).toHaveLength(1);
  expect(cs[0]).toMatchObject({ dueAt: null, dateStatus: "tbd" });
  expect(cs[0].evidence).toContain("before the next lab");
});
it("keeps a makeup separate from the missed obligation", () => {
  const cs = read("If you miss Quiz 3, take the makeup exam on October 22 at 5 pm.");
  expect(cs).toHaveLength(1);
  expect(cs[0]).toMatchObject({ title: "Makeup Exam", requirement: "conditional", dueAt: "2026-10-23T00:00:00Z" });
});
it("uses compact identifiers in a work column and leaves room codes alone", () => {
  const cs = read([row(["Date", "Projects", "Room"], ["Oct 20", "B4S2", "A3B2"])]);
  expect(cs.map(c => [c.title, c.type, c.dueAt])).toEqual([["B4S2", "project", "2026-10-21T06:59:00Z"]]);
});
it("reads the inline clock of a counted weekly series for every occurrence", () => {
  const cs = read("There are 4 weekly quizzes every Wednesday at 2pm. The first quiz is on Wednesday, October 7.");
  expect(cs).toHaveLength(4);
  expect(cs.map(c => c.startAt)).toEqual([7, 14, 21, 28].map(day => `2026-10-${String(day).padStart(2, "0")}T21:00:00Z`));
});
it("applies a row-level optional label and treats a compound makeup label as one task", () => {
  const cs = read([row(["Date", "Work due", "Notes"], ["Oct 20 (10 am)", "Lab 2 Quiz Makeup", "Optional"])]);
  expect(cs.map(c => [c.title, c.requirement, c.dueAt])).toEqual([["Lab 2 Quiz Makeup", "optional", "2026-10-20T17:00:00Z"]]);
});
