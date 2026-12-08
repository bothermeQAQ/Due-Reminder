import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { schoolTermOn } from "../../src/server/core/terms";

const at = (iso: string) => DateTime.fromISO(iso, { zone: "America/Los_Angeles" });

describe("the term a school is in", () => {
  it("is the published term covering the day, else the next to start, else none", () => {
    expect(schoolTermOn("UCSD", at("2026-12-08T09:00"))?.id).toBe("ucsd-fa26");
    // The day finals end still belongs to the term; the break leads to the next one.
    expect(schoolTermOn("UCSD", at("2026-12-12T23:00"))?.id).toBe("ucsd-fa26");
    expect(schoolTermOn("UCSD", at("2026-12-20T09:00"))?.id).toBe("ucsd-wi27");
    expect(schoolTermOn("UCSD", at("2027-08-01T09:00"))).toBeUndefined();
    expect(schoolTermOn("Some Other College", at("2026-12-08T09:00"))).toBeUndefined();
  });
});
