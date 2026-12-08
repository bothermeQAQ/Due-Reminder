/**
 * Consent for semantic extraction of a student's own content, end to end through the real pipeline
 * with the test-only mock provider: what is sent, and only with the permissions the student gave.
 */
import { AI_NOTICE } from "../../src/server/intelligence/consent";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { importText, importUpload } from "../../src/server/services/uploads";
import { registerMockProvider, type MockSemanticProvider } from "../../src/server/intelligence/mock-provider";
import { unregisterSemanticProvider } from "../../src/server/intelligence/provider";
import { updateSettings } from "../../src/server/services/settings";
import { exportData, deleteAccount } from "../../src/server/services/accounts";
import { reserveRequest } from "../../src/server/intelligence/request-budget";
import { semanticConfig } from "../../src/server/intelligence/provider";
import { CONTRACT_VERSION } from "../../src/server/intelligence/versions";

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

const email = "From: TA <ta@example.edu>\nDate: Mon, 30 Nov 2026 10:00:00 -0800\nSubject: [DEMO 202] Problem Set 5 extended\n\nProblem Set 5 is now due Friday, December 4 at 5:00 PM.";

async function aiUser() {
  const u = await createUser(db);
  await db.update(s.userSettings).set({ allowAiProcessing: true, aiNotice: AI_NOTICE, aiDecisionAt: new Date() }).where(eq(s.userSettings.userId, u.id));
  return u;
}

describe("with AI help turned on", () => {
  it("does not send a pasted email without the email permission", async () => {
    await importText(db, await aiUser(), { kind: "email", text: email });
    expect(mock.requests).toHaveLength(0);
  });

  it("does not send an imported .eml file without the email permission", async () => {
    await importUpload(db, await aiUser(), { kind: "auto", fileName: "extension.eml", bytes: Buffer.from(email) });
    expect(mock.requests).toHaveLength(0);
  });

  it("uses it for an email only with both permissions", async () => {
    const u = await aiUser();
    await db.update(s.userSettings).set({ allowAiForGmail: true }).where(eq(s.userSettings.userId, u.id));
    await importText(db, u, { kind: "email", text: email });
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].input).toContain("Problem Set 5 is now due Friday, December 4 at 5:00 PM.");
    expect(mock.requests[0].input).not.toContain("ta@example.edu");
    expect(mock.requests[0].input).not.toContain("From:");
    await db.update(s.userSettings).set({ allowAiProcessing: false }).where(eq(s.userSettings.userId, u.id));
    await importUpload(db, u, { kind: "auto", fileName: "extension.eml", bytes: Buffer.from(email) });
    expect(mock.requests).toHaveLength(1);
  });

  it("uses it for a pasted syllabus, records the run under the student, and imports an item both found once", async () => {
    const u = await aiUser();
    const text = "DEMO 101 syllabus. Homework 1 is due Friday, December 4 at 5 PM.\nThe reflection essay is due the last day of class, Friday, December 11.";
    mock = registerMockProvider({
      steps: [
        {
          kind: "success",
          output: {
            contractVersion: CONTRACT_VERSION,
            obligations: [{ id: "e", title: "Reflection essay", kind: "paper", requirement: "required", status: "explicit", precision: "date", schedule: { type: "point", due: { date: "2026-12-11", time: null, timeBasis: "none" } }, evidence: [{ document: "D1", quote: "The reflection essay is due the last day of class, Friday, December 11." }] }],
          },
          usage: { inputTokens: 900, outputTokens: 120 },
        },
      ],
    });
    const { batchId } = await importText(db, u, { kind: "syllabus", text });
    expect(mock.requests).toHaveLength(1);
    const items = await db.select().from(s.importItems).where(eq(s.importItems.batchId, batchId));
    // The rules read it as "Essay" on the same day: one item, under the rule-based identity, not two.
    const essays = items.filter((i) => /essay/i.test((i.candidate as { title: string }).title));
    expect(essays).toHaveLength(1);
    expect((essays[0].candidate as { previousExternalIds?: string[] }).previousExternalIds?.some((id) => id.includes(":sem:"))).toBe(true);
    const runs = await db.select().from(s.extractionRuns).where(eq(s.extractionRuns.userId, u.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ scope: "private", status: "succeeded", provider: "mock", model: "mock-model" });
    expect(runs[0].usage).toMatchObject({ inputTokens: 900, outputTokens: 120, costUsd: null });
  });

  it("requires the named disclosure for new grants, clears both grants on revocation and omits credentials from export", async () => {
    const u = await createUser(db);
    await expect(updateSettings(db, u, { allowAiProcessing: true })).rejects.toThrow("latest app");
    // The notice 1.1 shows is no longer enough: that app is told to update.
    await expect(updateSettings(db, u, { allowAiProcessing: true, aiConsentNotice: "gemini-v1" })).rejects.toThrow("Update Due Reminder");
    await updateSettings(db, u, { allowAiProcessing: true, allowAiForGmail: true, aiConsentNotice: AI_NOTICE });
    await importText(db, u, { kind: "email", text: email + " https://canvas.example.edu/feeds/calendars/example-secret.ics" });
    expect(mock.requests[0].input).not.toContain("example-secret");
    await db.update(s.userSettings).set({ calendarToken: "example-private-feed" }).where(eq(s.userSettings.userId, u.id));
    const exported = await exportData(db, u.id);
    expect(exported.privateExtractions).toHaveLength(1);
    expect(exported.privateExtractions[0]).not.toHaveProperty("model");
    expect(exported.privateExtractions[0]).not.toHaveProperty("provider");
    expect(exported.imports).toHaveLength(1);
    expect(exported.settings[0]).not.toHaveProperty("calendarToken");
    await updateSettings(db, u, { allowAiProcessing: false });
    expect((await exportData(db, u.id)).settings[0].allowAiForGmail).toBe(false);
    await deleteAccount(db, u.id);
    expect(await db.select().from(s.extractionRuns).where(eq(s.extractionRuns.userId, u.id))).toHaveLength(0);
    expect(await db.select().from(s.importItems).where(eq(s.importItems.userId, u.id))).toHaveLength(0);
  });

  it("reserves spend before overlapping transmissions and holds unknown usage", async () => {
    const config = { ...semanticConfig(), dailyTokenBudget: 1e8, priceInputPerMTok: 1, priceOutputPerMTok: 1, dailyCostLimitUsd: 0.002 };
    const req = { input: "example", instructions: "", schema: {}, schemaName: "test", maxOutputTokens: 100, signal: new AbortController().signal,
      metadata: { runId: "test", chunk: 0, chunks: 1, contractVersion: "test", instructionsVersion: "test" } };
    const settle = await reserveRequest(db, config, req);
    await expect(reserveRequest(db, config, req)).rejects.toThrow("budget");
    await settle({ inputTokens: 2, outputTokens: 3 });
    await expect(reserveRequest(db, config, req)).resolves.toBeTypeOf("function");
  });

  it("never sends anything from the sample workspace", async () => {
    const demo = await createUser(db, undefined, { isDemo: true });
    await db.update(s.userSettings).set({ allowAiProcessing: true, allowAiForGmail: true, aiNotice: AI_NOTICE, aiDecisionAt: new Date() }).where(eq(s.userSettings.userId, demo.id));
    await importText(db, demo, { kind: "syllabus", text: "DEMO 101 syllabus. Homework 1 is due Friday, December 4 at 5 PM." });
    expect(mock.requests).toHaveLength(0);
  });
});

describe("with semantic extraction off (the default)", () => {
  it("sends nothing even when the student turned AI help on", async () => {
    process.env.SEMANTIC_EXTRACTION_ENABLED = "false";
    try {
      await importText(db, await aiUser(), { kind: "syllabus", text: "DEMO 101 syllabus. Homework 1 is due Friday, December 4 at 5 PM." });
      expect(mock.requests).toHaveLength(0);
    } finally {
      process.env.SEMANTIC_EXTRACTION_ENABLED = "true";
    }
  });
});
