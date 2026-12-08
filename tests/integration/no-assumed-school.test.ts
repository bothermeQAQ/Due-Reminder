/**
 * A new account assumes nothing about where the student studies: no school, no school's term
 * calendar, no Los Angeles time. A school's published calendar is offered only when they name it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { signup } from "../../src/server/services/accounts";
import { createTerm, getSettings, listTerms, updateSettings } from "../../src/server/services/settings";
import { getDashboard } from "../../src/server/services/dashboard";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { presetsForSchool, schoolTermOn } from "../../src/server/core/terms";
import { DateTime } from "luxon";
import { cleanEmailBody } from "../../src/server/adapters/email";

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

describe("a new account", () => {
  it("starts with no school and no term, in the browser's own time zone", async () => {
    const u = await signup(db, { email: "toronto@example.edu", password: "correct-horse-battery", timezone: "America/Toronto" });
    expect(u.timezone).toBe("America/Toronto");
    expect(await db.select().from(s.terms).where(eq(s.terms.userId, u.id))).toHaveLength(0);
    const settings = await getSettings(db, u);
    expect(settings.school).toBeNull();
    expect(settings.currentTermId).toBeNull();
    // No "Week 10" or "Finals week" from someone else's calendar.
    expect((await getDashboard(db, u)).term).toBeNull();
  });

  it("falls back to UTC, not Los Angeles, when the browser sent no usable zone", async () => {
    expect((await signup(db, { email: "nozone@example.edu", password: "correct-horse-battery" })).timezone).toBe("UTC");
    expect((await signup(db, { email: "badzone@example.edu", password: "correct-horse-battery", timezone: "Mars/Olympus" })).timezone).toBe("UTC");
  });
});

describe("published term calendars", () => {
  it("are offered only to students who name that school", () => {
    for (const name of ["UCSD", "uc san diego", "University of California, San Diego", " UC  San Diego "]) expect(presetsForSchool(name).length).toBeGreaterThan(0);
    for (const name of [null, "", "University of Toronto", "UC Berkeley", "San Diego State University"]) expect(presetsForSchool(name)).toHaveLength(0);
  });
});

describe("a school picked from the U.S. list", () => {
  it("saves its name and IPEDS id, and typing a name by hand clears the id", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { schoolId: 110680 });
    let st = await getSettings(db, u);
    expect(st).toMatchObject({ school: "University of California-San Diego", schoolId: 110680 });
    // Its published calendar is found under the directory's spelling too.
    expect(presetsForSchool(st.school).length).toBeGreaterThan(0);
    await updateSettings(db, u, { school: "Some Other College" });
    st = await getSettings(db, u);
    expect(st).toMatchObject({ school: "Some Other College", schoolId: null });
    await expect(updateSettings(db, u, { schoolId: 999999999 })).rejects.toThrow(/Unknown school/);
  });

  it("makes the school's current or next published term the student's term, once", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { schoolId: 110680 });
    const expected = schoolTermOn("University of California-San Diego", DateTime.now());
    const st = await getSettings(db, u);
    const list = await listTerms(db, u.id);
    if (expected) expect(list.find((t) => t.id === st.currentTermId)).toMatchObject({ name: expected.name, startDate: expected.startDate });
    // Picking the school again neither adds the term twice nor replaces a term the student chose.
    await updateSettings(db, u, { schoolId: 110680 });
    expect(await listTerms(db, u.id)).toHaveLength(list.length);
    const own = await createTerm(db, u, { name: "My term", startDate: "2026-09-01", endDate: "2026-12-20", makeCurrent: true });
    await updateSettings(db, u, { schoolId: 110680 });
    expect((await getSettings(db, u)).currentTermId).toBe(own.id);
    // A school with no published calendar here gets no term.
    const other = await createUser(db);
    await updateSettings(db, other, { schoolId: 166027 });
    expect(await listTerms(db, other.id)).toHaveLength(0);
  });

  it("stores only the host of a Canvas address", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { canvasDomain: "https://canvas.ucsd.edu/calendar" });
    expect((await getSettings(db, u)).canvasDomain).toBe("canvas.ucsd.edu");
    await updateSettings(db, u, { canvasDomain: null });
    expect((await getSettings(db, u)).canvasDomain).toBeNull();
  });
});

describe("items whose source gave no time zone", () => {
  it("use the student's zone", async () => {
    const u = await createUser(db, undefined, { timezone: "Europe/Berlin" });
    const r = await ingestCandidates(db, u.id, [{ sourceType: "manual", externalId: "m-1", title: "Essay", type: "assignment", dueAt: "2026-12-10T22:59:00Z", dateStatus: "confirmed", evidence: "typed", confidence: 1 }]);
    const [t] = await db.select().from(s.tasks).where(eq(s.tasks.id, r.results[0].taskId!));
    expect(t.timezone).toBe("Europe/Berlin");
  });

  it("a forwarded email's zone-less date is read in the student's zone, not the server's", () => {
    const body = "FYI\n---------- Forwarded message ---------\nFrom: Instructor <instructor@example.edu>\nDate: Wed, Nov 25, 2026 at 10:15 AM\nSubject: Essay extended\n\nThe essay is now due Friday.";
    expect(cleanEmailBody(body, null, "Asia/Tokyo").forwarded?.date?.toISOString()).toBe("2026-11-25T01:15:00.000Z");
  });
});
