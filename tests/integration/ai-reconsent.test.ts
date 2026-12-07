/**
 * 1.2 adds what AI finds straight to a student's tasks, so a yes given under 1.1's notice no longer
 * counts: the student is asked again, on whichever app they open next, and nothing of theirs goes to
 * the AI service until they answer. One answer counts on every device. A no keeps everything else
 * working and deletes nothing. Through the real pipeline with the test-only mock provider.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { AI_NOTICE } from "../../src/server/intelligence/consent";
import { registerMockProvider, type MockSemanticProvider } from "../../src/server/intelligence/mock-provider";
import { unregisterSemanticProvider } from "../../src/server/intelligence/provider";
import { getSettings, updateSettings } from "../../src/server/services/settings";
import { importText } from "../../src/server/services/uploads";

const ENV = { SEMANTIC_EXTRACTION_ENABLED: "true", SEMANTIC_PROVIDER: "mock", SEMANTIC_MODEL: "mock-model", SEMANTIC_ALLOW_MOCK: "true" };
const saved: Record<string, string | undefined> = {};
let db: DB;
let close: () => Promise<void>;
let mock: MockSemanticProvider;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(async () => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  unregisterSemanticProvider("mock");
  await close();
});
beforeEach(() => {
  mock = registerMockProvider();
});

const SYLLABUS = "DEMO 101 syllabus. Homework 1 is due Friday, December 4, 2026 at 5 PM.";
const EMAIL = "From: TA <ta@example.edu>\nDate: Mon, 30 Nov 2026 10:00:00 -0800\nSubject: [DEMO 101] Homework 2\n\nHomework 2 is due Friday, December 11 at 5:00 PM.";
/** Asked by the web and iOS apps: no decision on record, and AI off. */
const asked = (st: Awaited<ReturnType<typeof getSettings>>) => st.aiDecisionAt === null && !st.allowAiProcessing;

/** A student as 1.1 left them: a yes, under no notice (from before 1.2's migration) or 1.1's. */
async function earlierYes(notice: string | null) {
  const u = await createUser(db);
  await db.update(s.userSettings).set({ allowAiProcessing: true, allowAiForGmail: true, aiNotice: notice, aiDecisionAt: new Date("2026-11-01T00:00:00Z") }).where(eq(s.userSettings.userId, u.id));
  return u;
}

describe("a student who allowed AI before 1.2", () => {
  it.each([null, "gemini-v1"])("is asked again, and nothing is sent until they answer (earlier notice: %s)", async (notice) => {
    const u = await earlierYes(notice);
    const st = await getSettings(db, u.id);
    expect(asked(st)).toBe(true);
    expect(st.allowAiForGmail).toBe(false);
    // Importing still works, by the rules alone; nothing goes to the AI service, email included.
    const r = await importText(db, u, { kind: "syllabus", text: SYLLABUS, route: true });
    expect(r.found).toBe(1);
    await importText(db, u, { kind: "email", text: EMAIL, route: true });
    expect(mock.requests).toHaveLength(0);
    expect(await db.select().from(s.extractionRuns).where(eq(s.extractionRuns.userId, u.id))).toHaveLength(0);
  });

  it("answers once for every device: yes turns AI back on and isn't asked again", async () => {
    const u = await earlierYes(null);
    await updateSettings(db, u, { allowAiProcessing: true, aiConsentNotice: AI_NOTICE });
    // What the other app reads on its next launch.
    const st = await getSettings(db, u.id);
    expect(asked(st)).toBe(false);
    expect(st.allowAiProcessing).toBe(true);
    // Email needs its own yes again.
    expect(st.allowAiForGmail).toBe(false);
    await importText(db, u, { kind: "syllabus", text: SYLLABUS, route: true });
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].input).toContain("Homework 1 is due Friday, December 4, 2026 at 5 PM.");
    await importText(db, u, { kind: "email", text: EMAIL, route: true });
    expect(mock.requests).toHaveLength(1);
    // Answering again changes nothing and asks nothing.
    await updateSettings(db, u, { allowAiProcessing: true, aiConsentNotice: AI_NOTICE });
    expect(asked(await getSettings(db, u.id))).toBe(false);
  });

  it("can say no: nothing is sent, nothing is deleted, and they aren't asked again", async () => {
    const u = await earlierYes("gemini-v1");
    await importText(db, u, { kind: "syllabus", text: SYLLABUS, route: true });
    const before = await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id));
    expect(before).toHaveLength(1);
    await updateSettings(db, u, { allowAiProcessing: false, aiConsentNotice: AI_NOTICE });
    const st = await getSettings(db, u.id);
    expect([st.aiDecisionAt !== null, st.allowAiProcessing, st.allowAiForGmail]).toEqual([true, false, false]);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toEqual(before);
    await importText(db, u, { kind: "syllabus", text: "DEMO 101. Homework 3 is due Friday, December 18, 2026 at 5 PM.", route: true });
    expect(mock.requests).toHaveLength(0);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toHaveLength(2);
  });

  it("can't say yes from a 1.1 app, which shows the earlier notice, but can say no from it", async () => {
    const u = await earlierYes("gemini-v1");
    await expect(updateSettings(db, u, { allowAiProcessing: true, aiConsentNotice: "gemini-v1" })).rejects.toMatchObject({ status: 400, message: "Update Due Reminder to turn on AI.", code: "ai_notice_outdated" });
    expect(asked(await getSettings(db, u.id))).toBe(true);
    await updateSettings(db, u, { allowAiProcessing: false, aiConsentNotice: "gemini-v1" });
    expect(asked(await getSettings(db, u.id))).toBe(false);
    expect((await getSettings(db, u.id)).allowAiProcessing).toBe(false);
  });
});

describe("other students", () => {
  it("a new student is asked under the current notice, once", async () => {
    const u = await createUser(db);
    expect(asked(await getSettings(db, u.id))).toBe(true);
    await updateSettings(db, u, { allowAiProcessing: true, aiConsentNotice: AI_NOTICE });
    const [row] = await db.select().from(s.userSettings).where(eq(s.userSettings.userId, u.id));
    expect(row.aiNotice).toBe(AI_NOTICE);
    expect(asked(await getSettings(db, u.id))).toBe(false);
  });

  it("a student who said no before 1.2 isn't asked again", async () => {
    const u = await createUser(db);
    await db.update(s.userSettings).set({ allowAiProcessing: false, aiNotice: null, aiDecisionAt: new Date("2026-11-01T00:00:00Z") }).where(eq(s.userSettings.userId, u.id));
    expect(asked(await getSettings(db, u.id))).toBe(false);
    await importText(db, u, { kind: "syllabus", text: SYLLABUS, route: true });
    expect(mock.requests).toHaveLength(0);
  });

  it("turning AI off later stops sending and keeps the answer", async () => {
    const u = await createUser(db);
    await updateSettings(db, u, { allowAiProcessing: true, aiConsentNotice: AI_NOTICE });
    await updateSettings(db, u, { allowAiProcessing: false });
    const st = await getSettings(db, u.id);
    expect([st.aiDecisionAt !== null, st.allowAiProcessing]).toEqual([true, false]);
    await importText(db, u, { kind: "syllabus", text: SYLLABUS, route: true });
    expect(mock.requests).toHaveLength(0);
  });
});
