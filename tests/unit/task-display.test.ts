import { describe, expect, it } from "vitest";
import { dueParts, groupByDay } from "../../src/lib/tasks";
import type { TaskDTO } from "../../src/lib/types";

const base = { id: "t", title: "Essay", type: "paper", course: null, description: null, releaseAt: null, startAt: null, endAt: null, lateDueAt: null, dateText: null, status: "open", completedAt: null, submissionStatus: "unknown", lifecycle: "active", url: null, confidence: 1, needsReview: false, sourceTypes: [], pendingConflicts: 0, reminderOffsets: null, recentChange: null, lastSyncedAt: null, createdAt: "", updatedAt: "", isDemo: false } as unknown as TaskDTO;

describe("date-only deadlines after a time-zone change", () => {
  // "Due Dec 5" imported in San Diego is stored as Dec 5, 11:59 PM Pacific.
  const t = { ...base, allDay: true, timezone: "America/Los_Angeles", dueAt: "2026-12-06T07:59:00Z", dateStatus: "time_assumed" } as TaskDTO;
  const now = Date.parse("2026-12-01T12:00:00Z");

  it("stay on their own calendar day for a student now in Shanghai", () => {
    expect(dueParts(t, "Asia/Shanghai", now).day).toBe("Saturday"); // not Sunday Dec 6
    expect(groupByDay([t], "Asia/Shanghai", now)[0].key).toBe("2026-12-05");
  });

  it("timed deadlines still convert to the student's zone", () => {
    const timed = { ...t, allDay: false, dateStatus: "confirmed" } as TaskDTO;
    expect(groupByDay([timed], "Asia/Shanghai", now)[0].key).toBe("2026-12-06");
  });
});

describe("the Upcoming list's 'from today' cut-off", () => {
  it("compares moments, not text, when the browser's zone differs from the account's", async () => {
    const { Settings } = await import("luxon");
    const { shownFromToday } = await import("../../src/lib/tasks");
    const previous = Settings.defaultZone;
    Settings.defaultZone = "America/Los_Angeles"; // the browser's own zone
    try {
      const now = Date.parse("2026-12-05T06:00:00Z"); // Dec 5, 3 PM in Tokyo
      // 1 AM today in Tokyo, which is still Dec 4 in the browser's zone.
      const early = { ...base, allDay: false, dueAt: "2026-12-04T16:00:00.000Z", dateStatus: "confirmed" } as TaskDTO;
      expect(shownFromToday(early, "Asia/Tokyo", now)).toBe(true);
      const yesterday = { ...early, dueAt: "2026-12-04T14:00:00.000Z" } as TaskDTO; // 11 PM Dec 4 in Tokyo
      expect(shownFromToday(yesterday, "Asia/Tokyo", now)).toBe(false);
    } finally {
      Settings.defaultZone = previous;
    }
  });
});

describe("a week the source gives instead of a day", () => {
  const tz = "America/Los_Angeles";
  const proposal = { ...base, title: "Project Proposal", type: "project", allDay: true, timezone: tz, dueAt: null, startAt: "2026-10-26T07:00:00.000Z", endAt: "2026-11-02T07:59:00.000Z", dateText: "Week 5", dateStatus: "week_only" } as TaskDTO;
  const finalExam = { ...proposal, title: "Final Exam", type: "final", startAt: "2026-12-14T08:00:00.000Z", endAt: "2026-12-20T07:59:00.000Z", dateText: "Finals week" } as TaskDTO;

  it("gets no day or time: an exam's window start is not when it starts", async () => {
    const { eventIso, isStalePast, windowEnd } = await import("../../src/lib/tasks");
    const { eventTime } = await import("../../src/lib/task-rules");
    for (const t of [proposal, finalExam]) {
      expect(eventIso(t)).toBeNull();
      expect(eventTime(t)).toBeNull();
      expect(windowEnd(t)).toBe(Date.parse(t.endAt!));
      expect(dueParts(t, tz, Date.parse("2026-12-06T20:00:00Z")).day).toBe(t.dateText);
    }
    // A dated exam keeps its start.
    expect(eventIso({ ...finalExam, dateStatus: "confirmed", allDay: false })).toBe(finalExam.startAt);
    // Past once the week is over, not "no date yet" forever.
    expect(isStalePast(proposal, Date.parse("2026-12-06T20:00:00Z"))).toBe(true);
    expect(isStalePast(finalExam, Date.parse("2026-12-06T20:00:00Z"))).toBe(false);
  });

  it("is listed in its week and kept from today until the week ends", async () => {
    const { groupByWeek, shownFromToday, termWeeks } = await import("../../src/lib/tasks");
    const now = Date.parse("2026-12-06T20:00:00Z");
    expect(shownFromToday(proposal, tz, now)).toBe(false);
    expect(shownFromToday(finalExam, tz, now)).toBe(true);
    const groups = groupByWeek([finalExam], tz, now, termWeeks(null, tz));
    expect(groups.map((g) => g.key)).not.toContain("nodate");
  });
});
