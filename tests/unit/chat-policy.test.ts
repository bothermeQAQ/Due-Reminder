import { describe, expect, it } from "vitest";
import { datesFitTerm, upcomingTermYear } from "../../src/lib/chat-policy";

describe("class chat terms", () => {
  it("accepts quarter and semester dates, and refuses another term's", () => {
    expect(datesFitTerm("fall", 2026, "2026-09-24", "2026-12-12")).toBe(true);
    expect(datesFitTerm("fall", 2026, "2026-08-24", "2026-12-18")).toBe(true);
    expect(datesFitTerm("winter", 2027, "2026-12-30", "2027-03-20")).toBe(true);
    expect(datesFitTerm("spring", 2027, "2027-01-12", "2027-05-14")).toBe(true);
    expect(datesFitTerm("spring", 2027, "2027-03-29", "2027-06-12")).toBe(true);
    expect(datesFitTerm("summer1", 2027, "2027-06-28", "2027-07-31")).toBe(true);
    expect(datesFitTerm("fall", 2026, null, "2026-12-12")).toBe(true);

    expect(datesFitTerm("winter", 2027, null, "2027-06-12")).toBe(false);
    expect(datesFitTerm("fall", 2026, "2026-01-05", "2026-12-12")).toBe(false);
    expect(datesFitTerm("fall", 2026, null, "2027-12-12")).toBe(false);
    expect(datesFitTerm("spring", 2027, "2027-06-12", "2027-03-29")).toBe(false);
  });

  it("fills in the year of the next term", () => {
    expect(upcomingTermYear("winter", "2026-12-21")).toBe(2027);
    expect(upcomingTermYear("fall", "2026-12-21")).toBe(2027);
    expect(upcomingTermYear("fall", "2026-09-01")).toBe(2026);
    expect(upcomingTermYear("winter", "2027-01-05")).toBe(2027);
    expect(upcomingTermYear("spring", "2027-02-01")).toBe(2027);
  });
});
