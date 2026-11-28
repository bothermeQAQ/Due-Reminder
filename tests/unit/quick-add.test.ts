import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "../../src/server/core/quick-add";
import { extractNumber } from "../../src/server/core/normalize";
import { scoreMatch } from "../../src/server/core/matching";

const tz = "America/Los_Angeles";
// Thursday Nov 26 2026, 10:00 AM in San Diego.
const now = new Date("2026-11-26T18:00:00Z");
const courses = [
  { id: "c1", code: "DSC 190", name: "Tools", aliases: ["DSC190_FA26_A00"] },
  { id: "c2", code: "CSE 100", name: null, aliases: [] },
];
const term = { name: "Fall 2026", startDate: "2026-09-24", endDate: "2026-12-12", week1Start: "2026-09-28", finalsStart: "2026-12-05", finalsEnd: "2026-12-11", timezone: tz };

describe("quick add", () => {
  it("understands course, weekday and time", () => {
    const r = parseQuickAdd("HW 5 dsc190 fri 11:59pm", { timezone: tz, now, courses });
    expect(r.title).toBe("HW 5");
    expect(r.type).toBe("homework");
    expect(r.courseId).toBe("c1");
    expect(r.dueAt).toBe("2026-11-28T07:59:00Z"); // Fri Nov 27, 11:59 PM PST
    expect(r.allDay).toBe(false);
    expect(r.spans.map((s) => s.kind)).toEqual(["course", "date"]);
  });

  it("a date without a time means that day (11:59 PM, time not stated)", () => {
    const r = parseQuickAdd("Midterm 2 CSE 100 Dec 3", { timezone: tz, now, courses });
    expect(r.title).toBe("Midterm 2");
    expect(r.type).toBe("midterm");
    expect(r.courseId).toBe("c2");
    expect(r.allDay).toBe(true);
    expect(r.dueAt).toBe("2026-12-04T07:59:00Z");
  });

  it("drops dangling connectors and keeps assignment names that look like codes", () => {
    const r = parseQuickAdd("PA 2 due tomorrow at 5pm", { timezone: tz, now, courses });
    expect(r.title).toBe("PA 2");
    expect(r.courseId).toBeNull();
    expect(r.unknownCourseCode).toBeNull();
    expect(r.dueAt).toBe("2026-11-28T01:00:00Z");
  });

  it("flags a course code that isn't one of the user's courses (with #)", () => {
    const r = parseQuickAdd("Essay draft #ling10 next tue", { timezone: tz, now, courses });
    expect(r.unknownCourseCode).toBe("LING 10");
    expect(r.warnings.join(" ")).toMatch(/LING 10 isn't one of your courses/);
    expect(r.warnings.join(" ")).toMatch(/ambiguous/);
  });

  it("resolves 'week 6 tue' with the term calendar", () => {
    const r = parseQuickAdd("Read chapter 4 week 6 tue", { timezone: tz, now, courses, term });
    expect(r.title).toBe("Read chapter 4");
    expect(r.dueAt).toBe("2026-11-04T07:59:00Z"); // Tue Nov 3 (week 6), 11:59 PM PST
  });

  it("no date → no due date", () => {
    const r = parseQuickAdd("Email TA about regrade", { timezone: tz, now, courses });
    expect(r.dueAt).toBeNull();
    expect(r.title).toBe("Email TA about regrade");
  });
});

describe("letter identifiers keep distinct items apart", () => {
  it("extracts letters after item words, not English articles", () => {
    expect(extractNumber("Homework A")).toBe("a");
    expect(extractNumber("Project Part B: Report")).toBe("b");
    expect(extractNumber("Lab C")).toBe("c");
    expect(extractNumber("Homework a reflection")).toBeNull();
    expect(extractNumber("Read a chapter")).toBeNull();
  });

  it("Homework A and Homework B on the same day are not the same task", () => {
    const due = new Date("2026-12-04T07:59:00Z");
    const task = { id: "t", title: "Homework A", normalizedTitle: "homework a", taskNumber: "a", type: "homework" as const, courseId: "c1", dueAt: due, deletedAt: null, crossKeys: [] };
    expect(scoreMatch({ title: "Homework B", type: "homework", dueAt: due.toISOString() }, "c1", task)).toBeNull();
    expect(scoreMatch({ title: "Homework A", type: "homework", dueAt: due.toISOString() }, "c1", task)?.score).toBeGreaterThan(0.8);
  });
});
