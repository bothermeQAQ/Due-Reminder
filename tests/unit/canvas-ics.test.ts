import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseIcs } from "../../src/server/adapters/canvas-ics";

const now = new Date("2026-11-26T12:00:00Z");
const tz = "America/Los_Angeles";

describe("Canvas ICS parsing", () => {
  const res = parseIcs(readFileSync("tests/fixtures/canvas-feed.ics", "utf8"), { timezone: tz, now });

  it("extracts assignments with course code, Canvas ids and real assignment URLs", () => {
    const hw = res.candidates.find((c) => c.externalId === "event-assignment-501")!;
    expect(hw.title).toBe("Homework 3: Shell Scripting");
    expect(hw.type).toBe("homework");
    expect(hw.course).toMatchObject({ code: "DSC190_FA26_A00", canvasCourseId: "77" });
    expect(hw.dueAt).toBe("2026-12-02T07:59:00Z"); // Tue Dec 1, 11:59 PM PST
    expect(hw.url).toBe("https://canvas.example.edu/courses/77/assignments/501");
    expect(hw.crossKeys).toEqual(["canvas:canvas.example.edu:assignment:501"]);
    expect(hw.description).toContain("Submit on Gradescope");
    expect(hw.evidenceAt).toBe("2026-11-20T18:00:00Z");
  });

  it("reads Canvas VALUE=DATE assignments as due 11:59 PM (Canvas' all_day convention), not 'time unknown'", () => {
    const r = res.candidates.find((c) => c.externalId === "event-assignment-502")!;
    expect(r.allDay).toBe(false);
    expect(r.dueAt).toBe("2026-12-12T07:59:00Z"); // Fri Dec 11, 11:59 PM PST
    expect(r.evidence).toMatch(/11:59 PM PST/);
  });

  it("anchors Canvas date-only assignments in the course time zone, not the traveller's", () => {
    const away = parseIcs(readFileSync("tests/fixtures/canvas-feed.ics", "utf8"), { timezone: "Asia/Shanghai", courseTimezone: tz, now });
    const r = away.candidates.find((c) => c.externalId === "event-assignment-502")!;
    expect(r.dueAt).toBe("2026-12-12T07:59:00Z"); // same instant as for a student in San Diego
    expect(r.timezone).toBe(tz);
    // Without a course time zone the user's zone is the only information we have.
    const noCourse = parseIcs(readFileSync("tests/fixtures/canvas-feed.ics", "utf8"), { timezone: "Asia/Shanghai", now });
    expect(noCourse.candidates.find((c) => c.externalId === "event-assignment-502")!.dueAt).toBe("2026-12-11T15:59:00Z");
  });

  it("keeps all-day semantics for generic (non-Canvas) all-day events", () => {
    const generic = parseIcs(
      ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//x//y//EN", "BEGIN:VEVENT", "UID:abc-1", "DTSTAMP:20261101T000000Z", "DTSTART;VALUE=DATE:20261204", "SUMMARY:Project proposal due", "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
      { timezone: tz, now, sourceType: "canvas_ics" },
    );
    expect(generic.candidates[0].allDay).toBe(true);
  });

  it("keeps exam calendar events with start/end and skips lectures", () => {
    const mt = res.candidates.find((c) => c.title === "Midterm Exam")!;
    expect(mt.type).toBe("midterm");
    expect(mt.startAt).toBe("2026-10-30T00:00:00Z");
    expect(mt.endAt).toBe("2026-10-30T01:20:00Z");
    expect(res.candidates.some((c) => c.title.startsWith("Lecture"))).toBe(false);
    expect(res.warnings.join(" ")).toMatch(/1 calendar event/);
  });

  it("maps assignment overrides to the parent assignment id", () => {
    const lab = res.candidates.find((c) => c.externalId === "event-assignment-override-4242")!;
    expect(lab.title).toBe("Lab 6 (Section B01)");
    expect(lab.crossKeys).toEqual(["canvas:canvas.example.edu:assignment:603"]);
  });

  it("reports a Canvas snapshot window of -30/+366 days", () => {
    expect(res.snapshotWindow!.start.toISOString()).toBe("2026-10-27T12:00:00.000Z");
    expect(res.snapshotIds).toHaveLength(4);
  });
});

describe("generic ICS: recurrence, exceptions, Windows TZID, DST", () => {
  const res = parseIcs(readFileSync("tests/fixtures/recurring-tz.ics", "utf8"), { timezone: tz, now: new Date("2026-10-15T00:00:00Z"), sourceType: "canvas_ics" });
  const quizzes = res.candidates.filter((c) => c.seriesKey === "reading-quiz-series@example.edu");

  it("expands RRULE, honours EXDATE and RECURRENCE-ID overrides", () => {
    expect(quizzes.map((q) => q.dueAt)).toEqual([
      "2026-10-21T06:59:00Z", // Tue Oct 20 23:59 PDT
      "2026-11-05T07:59:00Z", // moved occurrence: Wed Nov 4 23:59 PST (after DST ends Nov 1)
      "2026-11-11T07:59:00Z", // Tue Nov 10 23:59 PST
    ]);
    expect(quizzes[1].title).toBe("Reading Quiz (moved to Wednesday)");
    expect(new Set(quizzes.map((q) => q.externalId)).size).toBe(3);
  });

  it("is not treated as a Canvas snapshot (no removal window)", () => {
    expect(res.snapshotWindow).toBeUndefined();
  });

  it("rejects non-calendar input", () => {
    expect(() => parseIcs("<html>login</html>", { timezone: tz })).toThrow(/iCalendar/);
  });
});
