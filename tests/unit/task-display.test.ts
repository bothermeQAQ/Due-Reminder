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
