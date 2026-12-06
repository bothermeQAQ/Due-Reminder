/**
 * A late deadline keeps the precision its source gave: a date with no time stays a date (stored as the
 * end of that day and marked lateAllDay, like a date-only due date), and a stated time stays that time.
 */
import { readFileSync } from "node:fs";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { extractSyllabus } from "../../src/server/adapters/syllabus";
import { extractFromDocuments, type WebDocument } from "../../src/server/adapters/web";
import { parseGradescopeText } from "../../src/server/adapters/gradescope";
import { blocksFromPlainText } from "../../src/server/core/extract";
import { presetByName } from "../../src/server/core/terms";
import { materialize } from "../../src/server/intelligence/materialize";
import type { ValidatedObligation } from "../../src/server/intelligence/validate";
import type { SourceDocument } from "../../src/server/intelligence/context";
import { exceptionNote } from "../../src/lib/tasks";
import type { TaskDTO } from "../../src/lib/types";

const term = presetByName("Fall 2026")!;

function read(text: string, timezone = "America/Los_Angeles") {
  const r = extractSyllabus(blocksFromPlainText(text, undefined, { mergeWrapped: true }), {
    reference: DateTime.fromISO("2026-09-24", { zone: timezone }),
    timezone,
    term: { ...term, timezone },
    sourceType: "syllabus_text",
    fileLabel: "pasted",
  });
  return Object.fromEntries(r.candidates.map((c) => [c.title, c]));
}
const local = (iso: string | null | undefined, zone = "America/Los_Angeles") => DateTime.fromISO(iso!, { zone }).toFormat("ccc LLL d HH:mm");

describe("late deadlines in course text (rule-based)", () => {
  it("keeps a late deadline given as a date without a time date-only", () => {
    const t = read("Final Project due Wednesday, December 9 (Late Deadline: Thursday, December 10)");
    expect(t["Final Project"]).toMatchObject({ allDay: true, dateStatus: "time_assumed", lateAllDay: true });
    // Stored as the end of its day, the app's date-only convention; no time is claimed.
    expect(local(t["Final Project"].lateDueAt)).toBe("Thu Dec 10 23:59");
  });

  it("keeps a stated late time and its time zone", () => {
    const t = read("Final Project due Wednesday, December 9 at 5:00 PM (late deadline: Thursday, December 10 at 9:00 AM)");
    expect(t["Final Project"]).toMatchObject({ allDay: false, dateStatus: "confirmed", dueAt: "2026-12-10T01:00:00Z", lateDueAt: "2026-12-10T17:00:00Z" });
    expect(t["Final Project"].lateAllDay).toBeUndefined();
  });

  it("tells the regular deadline from the late one when only one has a time", () => {
    const timedDue = read("Assignment 7 due Tuesday, November 17 at 11:59 PM (late deadline: Thursday, November 19)")["Assignment 7"];
    expect(timedDue).toMatchObject({ allDay: false, dateStatus: "confirmed", lateAllDay: true });
    expect(local(timedDue.dueAt)).toBe("Tue Nov 17 23:59");
    expect(local(timedDue.lateDueAt)).toBe("Thu Nov 19 23:59");

    const timedLate = read("Assignment 7 due Tuesday, November 17 (late deadline: Thursday, November 19 at 5pm)")["Assignment 7"];
    expect(timedLate).toMatchObject({ allDay: true, dateStatus: "time_assumed" });
    expect(timedLate.lateAllDay).toBeUndefined();
    expect(local(timedLate.lateDueAt)).toBe("Thu Nov 19 17:00");
  });

  it("gives a due date the course's stated due time, but not the late deadline", () => {
    const t = read(`Assignments are due on Tuesdays at 11:59 PM.
Assignment 3 due Tuesday, October 13 (Late Deadline: Thursday, October 15)`);
    expect(t["Assignment 3"]).toMatchObject({ allDay: false, dateStatus: "confirmed", lateAllDay: true });
    expect(local(t["Assignment 3"].dueAt)).toBe("Tue Oct 13 23:59");
  });

  it("names the late day in the source's time zone, across the end of daylight saving time", () => {
    const ny = read("Project due Wednesday, December 9 (Late Deadline: Thursday, December 10)", "America/New_York")["Project"];
    expect(ny).toMatchObject({ lateAllDay: true, lateDueAt: "2026-12-11T04:59:00Z" });
    const beforeDst = read("Homework 4 due Wednesday, October 28 (late deadline Friday, October 30)")["Homework 4"];
    const afterDst = read("Homework 5 due Wednesday, November 4 (late deadline Monday, November 9)")["Homework 5"];
    expect(beforeDst).toMatchObject({ lateAllDay: true, lateDueAt: "2026-10-31T06:59:00Z" }); // PDT
    expect(afterDst).toMatchObject({ lateAllDay: true, lateDueAt: "2026-11-10T07:59:00Z" }); // PST
  });
});

describe("late deadlines in a followed GitHub repository", () => {
  it("reads DSC 190's final project late deadline as a date", () => {
    const snap = JSON.parse(readFileSync("bench/cases/ucsd-dsc190-fa26/source.json", "utf8")) as { docs: WebDocument[]; repoName?: string };
    const r = extractFromDocuments(snap.docs, { timezone: "America/Los_Angeles", term, sourceType: "github" }, { repoName: snap.repoName });
    const fp = r.candidates.find((c) => c.title === "Final Project" && c.lateDueAt)!;
    expect(fp).toMatchObject({ allDay: true, lateAllDay: true });
    expect(local(fp.lateDueAt)).toBe("Thu Dec 10 23:59");
    // Assignments that state 11:59 PM keep it, and have no late deadline to mark.
    const a1 = r.candidates.find((c) => c.title.startsWith("Assignment 01"))!;
    expect(a1).toMatchObject({ allDay: false, dateStatus: "confirmed" });
    expect(a1.lateAllDay).toBeUndefined();
  });
});

describe("late deadlines in pasted Gradescope text", () => {
  it("keeps a late due date without a time date-only, and one with a time timed", () => {
    const text = "Homework 3\tSubmitted\tNov 24 at 12:00AM\tDec 01 at 11:59PM\nLate Due Date: Dec 03\nHomework 4\tNo Submission\tDec 01 at 12:00AM\tDec 08 at 11:59PM\nLate Due Date: Dec 10 at 5:00PM";
    const [hw3, hw4] = parseGradescopeText(text, { timezone: "America/Los_Angeles", courseName: "DSC 190", reference: new Date("2026-11-26T00:00:00Z") }).candidates;
    expect(hw3).toMatchObject({ dueAt: "2026-12-02T07:59:00Z", lateDueAt: "2026-12-04T07:59:00Z", lateAllDay: true });
    expect(hw4).toMatchObject({ lateDueAt: "2026-12-11T01:00:00Z" });
    expect(hw4.lateAllDay).toBeUndefined();
  });
});

describe("late deadlines from an AI reading", () => {
  const docs: SourceDocument[] = [{ id: "D1", url: "https://example.edu/course", title: "Course", blocks: [{ text: "Final Project due December 9. Late deadline: December 10.", kind: "paragraph" }] }];
  const obligation = (late: { date: string; time?: string }): ValidatedObligation => ({
    id: "o1",
    title: "Final Project",
    kind: "project",
    requirement: "required",
    lifecycle: "scheduled",
    status: "explicit",
    precision: "date",
    schedule: { type: "point", due: { date: "2026-12-09" } },
    late,
    evidence: [{ document: "D1", quote: "Final Project due December 9. Late deadline: December 10." }],
    notes: [],
  } as unknown as ValidatedObligation);
  const ctx = { timezone: "America/Los_Angeles", term, sourceType: "github" as const, externalIdPrefix: "gh", documents: docs };

  it("keeps a late date without a time date-only", () => {
    const [c] = materialize([obligation({ date: "2026-12-10" })], ctx);
    expect(c).toMatchObject({ allDay: true, lateAllDay: true, lateDueAt: "2026-12-11T07:59:00Z" });
  });
  it("keeps a stated late time", () => {
    const [c] = materialize([obligation({ date: "2026-12-10", time: "17:00" })], ctx);
    expect(c.lateDueAt).toBe("2026-12-11T01:00:00Z");
    expect(c.lateAllDay).toBeUndefined();
  });
});

describe("the task's late note", () => {
  const task = (over: Partial<TaskDTO>) => ({ id: "t", title: "Final Project", type: "project", course: null, startAt: null, endAt: null, dueAt: "2026-12-10T07:59:00Z", allDay: true, lateDueAt: "2026-12-11T07:59:00Z", lateAllDay: false, timezone: "America/Los_Angeles", dateStatus: "time_assumed", dateText: null, status: "open", submissionStatus: "unknown", lifecycle: "active", pendingConflicts: 0, recentChange: null, ...over }) as unknown as TaskDTO;
  const now = Date.parse("2026-12-10T12:00:00Z"); // Thu Dec 10, 4 AM in Los Angeles: overdue, late window open
  it("names only the day when the late deadline has no time", () => {
    expect(exceptionNote(task({ lateAllDay: true }), "America/Los_Angeles", now)?.text).toBe("Late until Thu");
    // Seen from another zone, it is still the day the source gave.
    expect(exceptionNote(task({ lateAllDay: true }), "Asia/Tokyo", now)?.text).toBe("Late until Thu");
  });
  it("names the time when the late deadline has one", () => {
    expect(exceptionNote(task({ lateDueAt: "2026-12-11T01:00:00Z" }), "America/Los_Angeles", now)?.text).toBe("Late until Thu 5:00 PM");
  });
});
