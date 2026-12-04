import { describe, expect, it } from "vitest";
import { expandRecurrence, type RecurrenceRule } from "../../src/server/core/recurrence";
import { presetByName } from "../../src/server/core/terms";

const tz = "America/Los_Angeles";
const fall = presetByName("Fall 2026")!;

function rule(r: Partial<RecurrenceRule>): RecurrenceRule {
  return { frequency: "weekly", interval: 1, weekdays: [], except: [], changes: [], holidays: "unknown", ...r };
}
const local = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

describe("recurrence engine", () => {
  it("expands the DSC 190 quiz schedule: 8 Fridays from Oct 2 at 4:00 PM for 10 minutes, across the DST change", () => {
    const x = expandRecurrence(rule({ weekdays: [4], time: "16:00", durationMinutes: 10, firstDate: "2026-10-02", count: 8, numbering: { template: "Quiz {n}", start: 1 } }), { timezone: tz, term: fall });
    expect(x.resolution).toBe("resolved");
    expect(x.issues).toEqual([]);
    expect(x.occurrences.map((o) => o.date)).toEqual(["2026-10-02", "2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20"]);
    expect(x.occurrences.map((o) => o.key)).toEqual(["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"]);
    // 4:00 PM local on both sides of Nov 1 (PDT → PST): the UTC hour changes, the wall time doesn't.
    expect(x.occurrences[4].at.toUTC().toISO()).toBe("2026-10-30T23:00:00.000Z");
    expect(x.occurrences[5].at.toUTC().toISO()).toBe("2026-11-07T00:00:00.000Z");
    expect(x.occurrences.every((o) => o.at.hour === 16 && o.at.minute === 0 && o.end!.diff(o.at, "minutes").minutes === 10)).toBe(true);
    expect(x.occurrences[0].basis).toBe("explicit");
    expect(x.occurrences.slice(1).every((o) => o.basis === "derived")).toBe(true);
    expect(x.occurrences.map((o) => o.week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(local(x.occurrences[7].at.toISO()!)).toBe("Fri, Nov 20, 4:00 PM");
  });

  it("bounds an open-ended rule by the term's instructional weeks and calls it partial", () => {
    const x = expandRecurrence(rule({ weekdays: [6], time: "23:59" }), { timezone: tz, term: fall });
    expect(x.resolution).toBe("partial");
    expect(x.startFrom).toBe("term");
    expect(x.endFrom).toBe("term");
    expect(x.occurrences[0].date).toBe("2026-10-04");
    // Instruction ends Fri Dec 4 (finals start Dec 5): the last Sunday is Nov 29.
    expect(x.occurrences.at(-1)!.date).toBe("2026-11-29");
    expect(x.occurrences).toHaveLength(9);
  });

  it("does not guess which weeks a counted series covers when it has no first date", () => {
    const x = expandRecurrence(rule({ weekdays: [1], time: "23:59", count: 8 }), { timezone: tz, term: fall });
    expect(x.resolution).toBe("unresolved");
    expect(x.occurrences).toEqual([]);
    expect(x.issues.join(" ")).toMatch(/which week/);
    // When the count fills every slot of the term, the weeks are known.
    const all = expandRecurrence(rule({ weekdays: [1], time: "23:59", count: 10 }), { timezone: tz, term: fall });
    expect(all.occurrences).toHaveLength(10);
  });

  it("keeps a series with no end and no term to what the source states", () => {
    const x = expandRecurrence(rule({ weekdays: [4], firstDate: "2026-10-02" }), { timezone: tz, term: null });
    expect(x.occurrences.map((o) => o.date)).toEqual(["2026-10-02"]);
    expect(x.resolution).toBe("partial");
    expect(expandRecurrence(rule({ weekdays: [4] }), { timezone: tz, term: null }).resolution).toBe("unresolved");
  });

  it("skips excluded weeks without losing the count", () => {
    const x = expandRecurrence(rule({ weekdays: [4], firstDate: "2026-10-02", count: 8, numbering: { template: "Quiz {n}", start: 1 }, except: [{ week: 6, reason: "midterm" }] }), { timezone: tz, term: fall });
    expect(x.occurrences.map((o) => o.date)).not.toContain("2026-11-06");
    expect(x.occurrences).toHaveLength(8);
    expect(x.occurrences.at(-1)).toMatchObject({ date: "2026-11-27", key: "n8", state: "holiday" });
    expect(x.resolution).toBe("partial"); // Quiz 8 now falls on Thanksgiving Friday
  });

  it("follows the source's holiday policy", () => {
    const base = { weekdays: [2], firstDate: "2026-11-04", lastDate: "2026-11-18" };
    const unknown = expandRecurrence(rule({ ...base }), { timezone: tz, term: fall });
    expect(unknown.occurrences.map((o) => [o.date, o.state])).toEqual([["2026-11-04", "scheduled"], ["2026-11-11", "holiday"], ["2026-11-18", "scheduled"]]);
    expect(unknown.occurrences[1].notes[0]).toMatch(/Veterans Day/);
    expect(unknown.resolution).toBe("partial");
    const skip = expandRecurrence(rule({ ...base, holidays: "skip" }), { timezone: tz, term: fall });
    expect(skip.occurrences.map((o) => o.date)).toEqual(["2026-11-04", "2026-11-18"]);
    expect(skip.resolution).toBe("resolved");
    const keep = expandRecurrence(rule({ ...base, holidays: "keep" }), { timezone: tz, term: fall });
    expect(keep.occurrences.every((o) => o.state === "scheduled")).toBe(true);
  });

  it("moves or cancels one occurrence and keeps its identity", () => {
    const x = expandRecurrence(
      rule({ weekdays: [4], time: "16:00", firstDate: "2026-10-02", count: 4, numbering: { template: "Quiz {n}", start: 1 }, changes: [{ ordinal: 3, newDate: "2026-10-19", newTime: "10:00", cancelled: false }, { date: "2026-10-23", cancelled: true }] }),
      { timezone: tz, term: fall },
    );
    expect(x.occurrences[2]).toMatchObject({ key: "n3", date: "2026-10-19", originalDate: "2026-10-16", basis: "explicit" });
    expect(x.occurrences[2].at.hour).toBe(10);
    expect(x.occurrences[3]).toMatchObject({ key: "n4", state: "cancelled" });
  });

  it("re-expanding after a change keeps every other occurrence's key and date", () => {
    const r = rule({ weekdays: [4], firstDate: "2026-10-02", count: 8, numbering: { template: "Quiz {n}", start: 1 } });
    const before = expandRecurrence(r, { timezone: tz, term: fall });
    const after = expandRecurrence({ ...r, changes: [{ ordinal: 5, newDate: "2026-10-29", cancelled: false }] }, { timezone: tz, term: fall });
    const changed = after.occurrences.filter((o, i) => o.date !== before.occurrences[i].date || o.key !== before.occurrences[i].key);
    expect(changed.map((o) => o.key)).toEqual(["n5"]);
  });

  it("reports a count that disagrees with the stated end", () => {
    const x = expandRecurrence(rule({ weekdays: [4], firstDate: "2026-10-02", lastDate: "2026-12-04", count: 4 }), { timezone: tz, term: fall });
    expect(x.occurrences).toHaveLength(4);
    expect(x.resolution).toBe("partial");
    expect(x.issues.join(" ")).toMatch(/says 4/);
    const short = expandRecurrence(rule({ weekdays: [4], firstDate: "2026-10-02", lastDate: "2026-10-16", count: 8 }), { timezone: tz, term: fall });
    expect(short.occurrences).toHaveLength(3);
    expect(short.issues.join(" ")).toMatch(/only 3/);
  });

  it("flags a time that doesn't exist on the spring-forward day", () => {
    const x = expandRecurrence(rule({ frequency: "weekly", weekdays: [6], time: "02:30", firstDate: "2027-03-07", count: 2 }), { timezone: tz, term: null });
    expect(x.occurrences[1].date).toBe("2027-03-14");
    expect(x.occurrences[1].notes.join(" ")).toMatch(/daylight saving/);
    expect(x.occurrences[0].at.hour).toBe(2);
  });

  it("handles every-other-week and several weekdays", () => {
    const biweekly = expandRecurrence(rule({ weekdays: [0], interval: 2, firstDate: "2026-09-28", count: 3 }), { timezone: tz, term: fall });
    expect(biweekly.occurrences.map((o) => o.date)).toEqual(["2026-09-28", "2026-10-12", "2026-10-26"]);
    const tueThu = expandRecurrence(rule({ weekdays: [1, 3], time: "17:00", firstDate: "2026-09-29", count: 4 }), { timezone: tz, term: fall });
    expect(tueThu.occurrences.map((o) => o.date)).toEqual(["2026-09-29", "2026-10-01", "2026-10-06", "2026-10-08"]);
  });

  it("reports a first date that is not on the stated weekday", () => {
    const x = expandRecurrence(rule({ weekdays: [4], firstDate: "2026-10-01", count: 3 }), { timezone: tz, term: fall });
    expect(x.occurrences.map((o) => o.date)).toEqual(["2026-10-01", "2026-10-02", "2026-10-09"]);
    expect(x.resolution).toBe("partial");
  });

  it("starts at a stated week and ends at a stated week", () => {
    const x = expandRecurrence(rule({ weekdays: [2], firstWeek: 2, lastWeek: 4, time: "09:00" }), { timezone: tz, term: fall });
    expect(x.occurrences.map((o) => o.date)).toEqual(["2026-10-07", "2026-10-14", "2026-10-21"]);
    expect(x.resolution).toBe("resolved");
  });

  it("never throws on bad input", () => {
    expect(expandRecurrence(rule({ weekdays: [4], firstDate: "2026-02-30" }), { timezone: tz, term: fall }).resolution).toBe("unresolved");
    expect(expandRecurrence(rule({ weekdays: [4], firstDate: "2026-10-02", lastDate: "2026-09-01" }), { timezone: tz, term: fall }).resolution).toBe("unresolved");
    expect(expandRecurrence(rule({ weekdays: [4], firstWeek: 3 }), { timezone: tz, term: null }).resolution).toBe("unresolved");
  });
});
