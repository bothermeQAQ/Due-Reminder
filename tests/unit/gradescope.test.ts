import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGradescopeHtml, parseGradescopeText } from "../../src/server/adapters/gradescope";

const tz = "America/Los_Angeles";

describe("Gradescope saved-page import", () => {
  const r = parseGradescopeHtml(readFileSync("tests/fixtures/gradescope-course.html", "utf8"), { timezone: tz });
  it("parses course, names, release/due/late dates, status and URLs", () => {
    expect(r.candidates).toHaveLength(3);
    const hw3 = r.candidates[0];
    expect(hw3.title).toBe("Homework 3: Shell Scripting");
    expect(hw3.course).toMatchObject({ code: "DSC 190", gradescopeCourseId: "1410894" });
    expect(hw3.releaseAt).toBe("2026-11-24T08:00:00Z");
    expect(hw3.dueAt).toBe("2026-12-02T07:59:00Z");
    expect(hw3.lateDueAt).toBe("2026-12-04T07:59:00Z");
    expect(hw3.submissionStatus).toBe("submitted");
    expect(hw3.url).toBe("https://www.gradescope.com/courses/1410894/assignments/9001");
    expect(hw3.crossKeys).toEqual(["gradescope:assignment:9001"]);
    expect(r.candidates[1].submissionStatus).toBe("not_submitted");
    expect(r.candidates[1].crossKeys).toEqual(["gradescope:assignment:9002"]);
    expect(r.candidates[2]).toMatchObject({ type: "quiz", submissionStatus: "graded", dueAt: "2026-10-02T23:10:00Z" });
  });
  it("warns when the page has no assignment table", () => {
    const e = parseGradescopeHtml("<html><body>Log in</body></html>", { timezone: tz });
    expect(e.candidates).toHaveLength(0);
    expect(e.warnings[0]).toMatch(/No Gradescope assignment table/);
  });
});

describe("Gradescope pasted text", () => {
  it("parses tab-separated copied rows with late due dates", () => {
    const text = "Name\tStatus\tReleased\tDue\nHomework 3: Shell Scripting\tSubmitted\tNov 24 at 12:00AM\tDec 01 at 11:59PM\nLate Due Date: Dec 03 at 11:59PM\nHomework 4: Make and Docker\tNo Submission\tDec 01 at 12:00AM\tDec 08 at 11:59PM";
    const r = parseGradescopeText(text, { timezone: tz, courseName: "DSC 190", reference: new Date("2026-11-26T00:00:00Z") });
    expect(r.candidates).toHaveLength(2);
    expect(r.candidates[0]).toMatchObject({ title: "Homework 3: Shell Scripting", submissionStatus: "submitted", dueAt: "2026-12-02T07:59:00Z", lateDueAt: "2026-12-04T07:59:00Z", releaseAt: "2026-11-24T08:00:00Z" });
    expect(r.candidates[1]).toMatchObject({ submissionStatus: "not_submitted", dueAt: "2026-12-09T07:59:00Z" });
  });
});
