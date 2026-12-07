import { describe, expect, it } from "vitest";
import { bestMatch, decideDueChange, differentSeries, sameItemTitle, scoreMatch, type MatchableTask } from "../../src/server/core/matching";
import { extractNumber, normalizeCourseCode, normalizeTitle, inferType } from "../../src/server/core/normalize";

const task = (over: Partial<MatchableTask>): MatchableTask => ({ id: "t", courseId: "c1", title: "", normalizedTitle: "", taskNumber: null, type: "assignment", dueAt: null, deletedAt: null, crossKeys: [], ...over });
const T = (title: string, over: Partial<MatchableTask> = {}) => task({ title, normalizedTitle: normalizeTitle(title), taskNumber: extractNumber(title), type: inferType(title) === "other" ? "assignment" : inferType(title), ...over });

describe("normalisation", () => {
  it("canonicalises titles, numbers and course codes", () => {
    expect(normalizeTitle("HW1 [DSC190_FA26_A00]")).toBe("homework 1");
    expect(normalizeTitle("Assignment 08")).toBe("assignment 8");
    expect(extractNumber("Problem Set #3b")).toBe("3b");
    expect(extractNumber("Lab Two")).toBe("2");
    expect(normalizeCourseCode("DSC190_FA26_A00")).toBe("DSC 190");
    expect(normalizeCourseCode("cse 12b")).toBe("CSE 12B");
    expect(inferType("Final Exam")).toBe("final");
    expect(inferType("Final Project")).toBe("project");
    expect(inferType("Midterm 2")).toBe("midterm");
  });
});

describe("matching", () => {
  it("matches a short title to the same-numbered item with a subtitle (same course)", () => {
    const r = bestMatch({ title: "Assignment 08", type: "assignment", intent: "extension" }, "c1", [T("Assignment 08: Logging Into a Remote Server with SSH")]);
    expect(r.match?.score).toBeGreaterThanOrEqual(0.7);
  });
  it("never matches different numbers", () => {
    expect(scoreMatch({ title: "Homework 1", type: "homework" }, "c1", T("Homework 11"))).toBeNull();
  });
  it("never matches across courses", () => {
    expect(scoreMatch({ title: "Homework 1", type: "homework" }, "c1", T("Homework 1", { courseId: "c2" }))).toBeNull();
  });
  it("keeps distinct Canvas assignments separate even with identical titles and deadlines", () => {
    const dueAt = "2026-12-05T07:59:00Z";
    const match = scoreMatch({ title: "Lab 1", type: "lab", dueAt, crossKeys: ["canvas:x:assignment:12"] }, "c1",
      T("Lab 1", { dueAt: new Date(dueAt), crossKeys: ["canvas:x:assignment:11"] }));
    expect(match).toBeNull();
  });
  it("cross-source ids are decisive", () => {
    expect(scoreMatch({ title: "Something else", type: "assignment", crossKeys: ["canvas:x:assignment:1"] }, "c1", T("HW", { crossKeys: ["canvas:x:assignment:1"] }))?.score).toBe(1);
  });
  it("HW 3 / Homework 3 / Homework 3: Shell match", () => {
    const pool = [T("Homework 3: Shell Scripting", { dueAt: new Date("2026-12-02T07:59:00Z") })];
    expect(bestMatch({ title: "HW3", type: "homework", dueAt: "2026-12-02T07:59:00Z" }, "c1", pool).match).not.toBeNull();
  });
  it("quiz and project with same number are not merged", () => {
    expect(scoreMatch({ title: "Quiz 2", type: "quiz" }, "c1", T("Project 2", { type: "project" }))).toBeNull();
  });
  it("keeps two qualified series of the same kind apart, whatever the qualifier", () => {
    expect(scoreMatch({ title: "Participation Assignment 2", type: "assignment" }, "c1", T("Methodology Assignment 2"))).toBeNull();
    expect(scoreMatch({ title: "Written Homework 3", type: "homework" }, "c1", T("Online Homework 3"))).toBeNull();
    expect(scoreMatch({ title: "Lab Quiz 1", type: "quiz" }, "c1", T("Lecture Quiz 1"))).toBeNull();
    // A qualifier on one side only is still the same item.
    expect(scoreMatch({ title: "Homework 3", type: "homework" }, "c1", T("Written Homework 3"))).not.toBeNull();
    expect(differentSeries(normalizeTitle("Group Project 2"), normalizeTitle("Project 2: Proposal"))).toBe(false);
  });
  it("never takes a redemption quiz a week later for the quiz it redeems, but matches a qualified title on the same day", () => {
    const quiz = T("Quiz 1", { type: "quiz", dueAt: new Date("2026-10-02T23:00:00Z") });
    expect(scoreMatch({ title: "Weekly Quiz Redemption 1", type: "quiz", dueAt: "2026-10-09T23:00:00Z" }, "c1", quiz)).toBeNull();
    const project = T("Project 1", { type: "project", dueAt: new Date("2026-09-04T06:45:00Z") });
    expect(scoreMatch({ title: "Guided Project 1", type: "project", dueAt: "2026-09-04T06:45:00Z" }, "c1", project)!.score).toBeGreaterThanOrEqual(0.7);
    const assignment = T("Assignment 08", { dueAt: new Date("2026-11-25T07:59:00Z") });
    expect(scoreMatch({ title: "Assignment 08: Logging Into a Remote Server with SSH", type: "assignment", dueAt: "2026-12-02T07:59:00Z" }, "c1", assignment)).not.toBeNull();
  });
  it("tells from titles alone when two readings name the same item", () => {
    expect(sameItemTitle({ title: "Assignment 01", type: "assignment" }, { title: "Assignment 01: The Haunted Server", type: "assignment" })).toBe(true);
    expect(sameItemTitle({ title: "HW3", type: "homework" }, { title: "Homework 3", type: "homework" })).toBe(true);
    expect(sameItemTitle({ title: "Quiz 1", type: "quiz" }, { title: "Quiz 10", type: "quiz" })).toBe(false);
    expect(sameItemTitle({ title: "Quiz 1", type: "quiz" }, { title: "Redemption Quiz 1", type: "quiz" })).toBe(false);
    expect(sameItemTitle({ title: "Quiz 1", type: "quiz" }, { title: "Weekly Quiz Redemption 1", type: "quiz" })).toBe(false);
    expect(sameItemTitle({ title: "Participation Assignment 2", type: "assignment" }, { title: "Methodology Assignment 2", type: "assignment" })).toBe(false);
    expect(sameItemTitle({ title: "Project", type: "project" }, { title: "Project Proposal", type: "project" })).toBe(false);
  });
});

describe("due-date decisions", () => {
  const base = { incomingSource: "canvas_ics" as const, incomingEvidenceAt: null, incomingConfidence: 0.95, sameSourceAsOwner: false, observationChanged: true, owner: null, lockedByUser: false };
  const d = (s: string) => new Date(s);
  it("ignores repeats of an already-reported value", () => {
    expect(decideDueChange({ ...base, currentDueAt: d("2026-12-01T00:00:00Z"), incomingDueAt: d("2026-12-03T00:00:00Z"), observationChanged: false }).action).toBe("ignore");
  });
  it("manual edits are never silently overwritten", () => {
    expect(decideDueChange({ ...base, currentDueAt: d("2026-12-01T00:00:00Z"), incomingDueAt: d("2026-12-03T00:00:00Z"), lockedByUser: true }).action).toBe("conflict");
  });
  it("a syllabus or page restating the date an announcement replaced is not new information; a platform still is asked about", () => {
    const owner = { sourceType: "email_file" as const, evidenceAt: d("2026-11-28T00:00:00Z"), isManual: false };
    const restated = { ...base, incomingSource: "syllabus_pdf" as const, incomingConfidence: 0.9, currentDueAt: d("2026-12-03T07:59:00Z"), incomingDueAt: d("2026-12-02T07:59:00Z"), owner };
    expect(decideDueChange({ ...restated, supersededByAnnouncement: true }).action).toBe("ignore");
    expect(decideDueChange({ ...restated, supersededByAnnouncement: false }).action).toBe("conflict");
    expect(decideDueChange({ ...restated, incomingSource: "canvas_ics", supersededByAnnouncement: true }).action).toBe("conflict");
  });
  it("older change notices don't override newer platform data", () => {
    const r = decideDueChange({ ...base, incomingSource: "gmail", incomingIntent: "extension", incomingEvidenceAt: d("2026-11-01T00:00:00Z"), incomingConfidence: 0.9, currentDueAt: d("2026-12-01T00:00:00Z"), incomingDueAt: d("2026-12-03T00:00:00Z"), owner: { sourceType: "canvas_api", evidenceAt: d("2026-11-20T00:00:00Z"), isManual: false } });
    expect(r.action).toBe("conflict");
  });
});
