import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { parseScheduleTable } from "@/server/adapters/schedule-table";

const ctx = { reference: DateTime.fromISO("2027-02-01"), timezone: "America/Los_Angeles" };
const read = (text: string) => parseScheduleTable(text, ctx, "Shared schedule");

describe("course spreadsheet imports", () => {
  it("reads quoted CSV, a separate local time, and BOM-prefixed clipboard cells", () => {
    const [c] = read('Course,Title,Due date,Time\r\nBIO 101,"Plants, part 2",2027-03-19,17:30').candidates;
    expect(c).toMatchObject({ title: "Plants, part 2", course: { code: "BIO 101" }, dueAt: "2027-03-20T00:30:00.000Z", dateStatus: "confirmed" });
    const again = read("\uFEFFTitle\tDue date\tCourse\nPlants, part 2\t2027-03-19T17:30\tBIO 101").candidates[0];
    expect(again.externalId).toBe(c.externalId);
  });
  it("prefers explicit deadline columns over generic schedule dates and times", () => {
    const rows = read("Title,Date,Time,Due date,Due time\nEssay,2027-03-12,08:00,2027-03-19,17:30\nQuiz,2027-03-13,09:00,,").candidates;
    expect(rows[0]).toMatchObject({ dueAt: "2027-03-20T00:30:00.000Z", dateStatus: "confirmed" });
    expect(rows[1]).toMatchObject({ dueAt: null, dateStatus: "tbd" });
  });

  it("keeps class time with its own date column when the due date has no time", () => {
    const [row] = read("Title,Date,Time,Deadline\nEssay,2027-03-12,08:00,2027-03-19").candidates;
    expect(row).toMatchObject({ dueAt: "2027-03-20T06:59:00.000Z", allDay: true });
  });

  it("keeps uncertain dates open and omits private unused columns from evidence", () => {
    const rows = read("Title,Deadline,Comments\nLab,03/04/2027,private grade\nPortfolio,TBD,private grade\nQuiz,2027-04-08,private grade").candidates;
    expect(rows.map(c => c.dateStatus)).toEqual(["tbd", "tbd", "time_assumed"]);
    expect(rows[0].warnings).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("private grade");
  });
  it("reads 2/3 the way the rest of the column does, as Google Sheets and Excel copy it", () => {
    const us = read("Assignment\tDue date\tTime\nLab 1\t1/15/2027\t5:00 PM\nLab 2\t2/3/2027\t11:59 PM\nLab 3\t3/12/2027 23:59:00\t");
    expect(us.candidates.map(c => [c.dueAt, c.dateStatus, c.dateText])).toEqual([
      ["2027-01-16T01:00:00.000Z", "confirmed", "1/15/2027 5:00 PM"],
      ["2027-02-04T07:59:00.000Z", "confirmed", "2/3/2027 11:59 PM"],
      ["2027-03-13T07:59:00.000Z", "confirmed", "3/12/2027 23:59:00"],
    ]);
    expect(us.warnings.join(" ")).toMatch(/month first.*1\/15\/2027/);
    const dayFirst = read("Title,Due date\nLab 1,15/01/2027\nLab 2,03/02/2027").candidates;
    expect(dayFirst[1]).toMatchObject({ dateStatus: "time_assumed", dueAt: "2027-02-04T07:59:00.000Z" });
    // Both orders in one column, or no telling row: the date stays open for the student to set.
    expect(read("Title,Due\nA,1/15/2027\nB,15/1/2027\nC,2/3/2027").candidates[2].dateStatus).toBe("tbd");
    expect(read("Title,Due\nC,2/3/2027 5 PM").candidates[0].dateStatus).toBe("tbd");
  });
  it("preserves repeat occurrences after reordering, refuses broken tables and excessive batches", () => {
    const one = read("Task,Date\nReading,2027-03-02\nReading,2027-03-09").candidates;
    const two = read("Task,Date\nReading,2027-03-09\nReading,2027-03-02").candidates;
    expect(one[0].externalId).toBe(two[1].externalId);
    expect(one[0].externalId).not.toBe(one[1].externalId);
    expect(() => read("Course,Marks\nBIO,82")).toThrow(/Title and a Due date/);
    expect(() => read('Title,Deadline\n"unclosed,March 3')).toThrow(/could not be read/);
    expect(() => read("Title,Date\n" + "Reading,TBD\n".repeat(501))).toThrow(/500/);
  });
});
