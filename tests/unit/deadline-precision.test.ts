/** Changed and disputed deadline values name a date with no time by its day, in the task's own zone. */
import { describe, expect, it } from "vitest";
import { fmtChangeValue } from "../../src/lib/format";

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
