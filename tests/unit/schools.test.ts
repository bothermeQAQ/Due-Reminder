import { describe, expect, it, vi } from "vitest";
import { DateTime } from "luxon";
import { schoolById, searchSchools, typicalTerms } from "../../src/server/core/schools";
import { directoryTerms, findCanvasSchools } from "../../src/server/adapters/canvas-directory";
import { canvasHost } from "../../src/server/services/settings";

const first = (q: string) => searchSchools(q, 5)[0];

describe("U.S. school search", () => {
  it("finds schools by the abbreviation students use", () => {
    expect(first("ucsd")).toMatchObject({ id: 110680, name: "University of California-San Diego", calendar: "quarter", web: "ucsd.edu" });
    expect(first("UCLA")).toMatchObject({ id: 110662, calendar: "quarter" });
    expect(first("mit")?.name).toBe("Massachusetts Institute of Technology");
    expect(first("nyu")?.name).toBe("New York University");
  });

  it("finds schools by name, partial name, or city", () => {
    expect(first("harvard")?.name).toBe("Harvard University");
    expect(first("University of California-Berkeley")?.calendar).toBe("semester");
    expect(searchSchools("san diego", 20).map((s) => s.id)).toEqual(expect.arrayContaining([110680, 122409]));
    // A large university whose name contains the city isn't buried under smaller schools named after it.
    expect(searchSchools("san diego", 4).map((s) => s.id)).toContain(110680);
    expect(searchSchools("los angeles", 4).map((s) => s.id)).toContain(110662);
    expect(first("stanf")?.name).toBe("Stanford University");
  });

  it("ignores case, punctuation and accents, and returns nothing for an empty query", () => {
    expect(first("  U.C.S.D. ")?.id).toBe(110680);
    expect(searchSchools("", 5)).toEqual([]);
    expect(searchSchools("zzzz-no-such-school", 5)).toEqual([]);
  });

  it("looks schools up by IPEDS id", () => {
    expect(schoolById(110680)?.state).toBe("CA");
    expect(schoolById(1)).toBeNull();
    expect(schoolById(null)).toBeNull();
  });
});

describe("typical term dates", () => {
  const on = (d: string) => DateTime.fromISO(d, { zone: "America/Los_Angeles" });

  it("gives a quarter school its fall, winter and spring quarters", () => {
    expect(typicalTerms("quarter", on("2026-12-03"))).toEqual([
      { id: "typical-quarter-fall-2026", name: "Fall 2026", startDate: "2026-09-21", endDate: "2026-12-11", week1Start: "2026-09-21", finalsStart: "2026-12-07", finalsEnd: "2026-12-11", calendar: "quarter" },
      { id: "typical-quarter-winter-2027", name: "Winter 2027", startDate: "2027-01-04", endDate: "2027-03-19", week1Start: "2027-01-04", finalsStart: "2027-03-15", finalsEnd: "2027-03-19", calendar: "quarter" },
      { id: "typical-quarter-spring-2027", name: "Spring 2027", startDate: "2027-03-29", endDate: "2027-06-11", week1Start: "2027-03-29", finalsStart: "2027-06-07", finalsEnd: "2027-06-11", calendar: "quarter" },
    ]);
  });

  it("gives a semester school fall and spring, spring starting after Martin Luther King Jr. Day", () => {
    const [fall, spring] = typicalTerms("semester", on("2026-12-03"));
    expect(fall).toMatchObject({ name: "Fall 2026", startDate: "2026-08-24", finalsStart: "2026-12-07", endDate: "2026-12-11" });
    expect(spring).toMatchObject({ name: "Spring 2027", week1Start: "2027-01-18", startDate: "2027-01-19", finalsStart: "2027-05-03", endDate: "2027-05-07" });
  });

  it("gives a 4-1-4 school a January term without finals", () => {
    const names = typicalTerms("4-1-4", on("2026-12-03")).map((t) => `${t.name} ${t.startDate}–${t.endDate} ${t.finalsStart ?? "no finals"}`);
    expect(names).toEqual(["Fall 2026 2026-09-08–2026-12-18 2026-12-14", "January Term 2027 2027-01-04–2027-01-29 no finals", "Spring 2027 2027-02-01–2027-05-21 2027-05-17"]);
  });

  it("drops terms that ended weeks ago and offers next fall from April", () => {
    expect(typicalTerms("semester", on("2027-02-10")).map((t) => t.name)).toEqual(["Spring 2027"]);
    expect(typicalTerms("semester", on("2027-04-15")).map((t) => t.name)).toEqual(["Spring 2027", "Fall 2027"]);
    expect(typicalTerms("semester", on("2027-08-01")).map((t) => t.name)).toEqual(["Fall 2027", "Spring 2028"]);
  });

  it("offers both shapes when the school's calendar is something else", () => {
    const cals = new Set(typicalTerms("trimester", on("2026-12-03")).map((t) => t.calendar));
    expect([...cals]).toEqual(["semester", "quarter"]);
    expect(new Set(typicalTerms(null, on("2026-12-03")).map((t) => t.calendar)).size).toBe(2);
  });
});

describe("Canvas addresses", () => {
  it("searches the Canvas directory by the school's name, campus and web name", () => {
    expect(directoryTerms(schoolById(110680)!)).toEqual(["University of California San Diego", "San Diego", "ucsd"]);
  });

  it("puts the school's own Canvas first and drops other schools once it is found", async () => {
    const rows = [
      { name: "Altus Schools Audeo", domain: "altus.instructure.com" },
      { name: "UC San Diego Extended Studies", domain: "extcanvas.ucsd.edu" },
      { name: "UC San Diego", domain: "ucsd.instructure.com" },
      { name: "Design Institute of San Diego", domain: "id.instructure.com" },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(rows), { status: 200 })));
    try {
      const found = await findCanvasSchools("", schoolById(110680));
      expect(found.map((r) => r.domain)).toEqual(["ucsd.instructure.com", "extcanvas.ucsd.edu"]);
      // A typed search for another name keeps every match.
      expect((await findCanvasSchools("design institute", null)).length).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps only the host of a pasted Canvas address", () => {
    expect(canvasHost("https://canvas.ucsd.edu/calendar#view_name=month")).toBe("canvas.ucsd.edu");
    expect(canvasHost("BruinLearn.UCLA.edu")).toBe("bruinlearn.ucla.edu");
    expect(() => canvasHost("not a host")).toThrow();
  });
});

describe("school search ranking", () => {
  it("puts the main campus and the larger school first among equal matches", () => {
    expect(first("ohio state")?.name).toBe("Ohio State University-Main Campus");
    expect(first("uw")?.name).toBe("University of Washington-Seattle Campus");
  });
});
