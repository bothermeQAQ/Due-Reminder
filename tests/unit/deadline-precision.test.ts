/** Changed and disputed deadline values name a date with no time by its day, in the task's own zone. */
import { describe, expect, it } from "vitest";
import { editedDeadlineIso, reviewWarnings, fmtChangeValue } from "../../src/lib/format";

describe("a changed or disputed deadline value", () => {
  const thuEndOfDay = "2026-12-11T07:59:00.000Z"; // Thu Dec 10, 11:59 PM in Los Angeles
  it("shows a date with no time as its day only", () => {
    expect(fmtChangeValue("due_at", thuEndOfDay, "America/Los_Angeles", true, "America/Los_Angeles")).toBe("Thu Dec 10");
  });
  it("names that day where the task is, not where the student is", () => {
    expect(fmtChangeValue("due_at", thuEndOfDay, "Asia/Tokyo", true, "America/Los_Angeles")).toBe("Thu Dec 10");
  });
  it("keeps a stated time, in the student's zone", () => {
    expect(fmtChangeValue("due_at", thuEndOfDay, "America/Los_Angeles")).toBe("Thu Dec 10, 11:59 PM");
    expect(fmtChangeValue("late_due_at", "2026-12-11T01:00:00.000Z", "America/New_York", false, "America/Los_Angeles")).toBe("Thu Dec 10, 8:00 PM");
  });
  it("leaves other values alone", () => {
    expect(fmtChangeValue("lifecycle", "removed_at_source", "America/Los_Angeles", true, "America/Los_Angeles")).toBe("removed at source");
    expect(fmtChangeValue("due_at", null, "America/Los_Angeles", true)).toBe("no date");
    expect(fmtChangeValue("submission_status", null, "America/Los_Angeles")).toBe("none");
  });
});

it("anchors date-only exam reminders to the start of the course day in both date editors", () => {
  const input = (time: string, exam: boolean) => editedDeadlineIso("2026-12-16", time, "America/Los_Angeles", "Asia/Tokyo", exam);
  expect(input("", true)).toBe("2026-12-15T15:00:00.000Z");
  expect(input("", false)).toBe("2026-12-16T14:59:00.000Z");
  expect(input("09:00", true)).toBe("2026-12-16T17:00:00.000Z");
});

it("hides only the reason that duplicates the displayed TBD date", () => {
  const warnings = ["Date marked TBD/TBA in the source.", "Exam time TBD; sources disagree on the week."];
  expect(reviewWarnings("TBD", warnings)).toEqual(warnings.slice(1));
  expect(reviewWarnings("Dec 16", warnings)).toEqual(warnings);
});
