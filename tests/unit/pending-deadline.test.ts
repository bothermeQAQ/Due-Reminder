import { DateTime } from "luxon";
import { expect, it } from "vitest";
import { extractDeadlines, type TextBlock } from "@/server/core/extract";

const ctx = {
  reference: DateTime.fromISO("2026-09-21", { zone: "America/Los_Angeles" }),
  timezone: "America/Los_Angeles", sourceType: "web" as const, externalIdPrefix: "schedule",
};
function read(...blocks: (TextBlock | string)[]) {
  return extractDeadlines(blocks.map(b => typeof b === "string" ? { text: b } : b), { ...ctx, mode: "document" }).candidates;
}
function table(day: string, time?: string): TextBlock {
  const cells = ["Homework 3", day, ...(time ? [time] : [])];
  return { kind: "table_row", header: ["Assignment", "Due date", ...(time ? ["Due time"] : [])], cells, text: cells.join(" | ") };
}

it.each([
  "Homework 3 released on Oct 12, due TBD.",
  "Homework 3 due date TBD (was October 18 at 5 PM)",
  "Midterm exam date to be announced after October 18.",
  "Midterm exam date TBD (previously Friday of Week 5)",
  "Homework 3 due date changed from October 19 to TBD",
  "Homework 3 was due October 18 at 5 PM, new deadline TBA.",
])("leaves an explicitly unknown deadline open despite another date in %s", (text) => {
  expect(read(text)).toMatchObject([{ dueAt: null, startAt: null, endAt: null, dateStatus: "tbd", evidence: text }]);
});

it("preserves the known window while an exam's exact day is pending", () => {
  expect(read("Midterm exam in Week 5, date TBD")).toMatchObject([{ dueAt: null, dateStatus: "week_only", dateText: "Week 5" }]);
});

it("does not use the old deadline in a table cell", () => {
  expect(read(table("TBD (was Oct 18)"))).toMatchObject([{ dueAt: null, dateStatus: "tbd" }]);
});

it.each(["room TBD", "late deadline TBA", "location to be announced", "grades will be announced later"])("keeps the stated deadline when only another detail is unknown (%s)", note => {
  const dated = "October 19 at 5 PM (" + note + ")";
  for (const block of [table(dated), "Homework 3 due " + dated]) {
    expect(read(block)).toMatchObject([{ dueAt: "2026-10-20T00:00:00Z", dateStatus: "confirmed", allDay: false }]);
  }
});

it("keeps the date if the course gives a time policy but this item's time is explicitly unknown", () => {
  const policy = "Homework is due on Mondays at 5 PM.";
  for (const block of ["Homework 3 due October 19, time is TBD", "Homework 3 due October 19, time not yet announced", table("October 19 (time TBA)"), table("October 19", "TBD")]) {
    const item = read(policy, block).find(c => c.title === "Homework 3");
    expect(item).toMatchObject({ dueAt: "2026-10-20T06:59:00Z", dateStatus: "time_assumed", allDay: true });
    expect(item?.evidence).toMatch(/TB[AD]|not yet announced/);
  }
  const normal = read(policy, "Homework 3 due October 19").find(c => c.title === "Homework 3");
  expect(normal).toMatchObject({ dueAt: "2026-10-20T00:00:00Z", dateStatus: "confirmed", allDay: false });
});

it("does not inherit the old clock when an extension explicitly leaves the new time open", () => {
  const text = "Homework 3 extended from October 12 at 5 PM to October 19, time TBD.";
  const { candidates } = extractDeadlines([{ text }], { ...ctx, mode: "message", intent: "extension" });
  expect(candidates).toMatchObject([{ dueAt: "2026-10-20T06:59:00Z", allDay: true, inheritTime: false }]);
});

it("keeps a newly announced date that used to be unknown", () => {
  expect(read("Homework 3 moved from TBD to October 19 at 5 PM")).toMatchObject([{ dueAt: "2026-10-20T00:00:00Z", allDay: false }]);
});

it("respects an occurrence's pending date or time in a counted weekly series", () => {
  const series = "There are 4 weekly quizzes at the start of discussion. The first quiz is on Wednesday, October 7.";
  const items = read("Discussion: Wednesday 2:00–2:50pm.", series, "Quiz 2 date TBD (was October 14 at 2pm).", "Quiz 3 on October 21, time TBD.");
  expect(items).toHaveLength(4);
  expect(items.find(c => c.title === "Quiz 2")).toMatchObject({ dueAt: null, startAt: null, dateStatus: "tbd" });
  expect(items.find(c => c.title === "Quiz 3")).toMatchObject({ allDay: true, dateStatus: "time_assumed" });
  expect(items.find(c => c.title === "Quiz 4")).toMatchObject({ allDay: false, startAt: "2026-10-28T21:00:00Z" });
});
