import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { extractWithAi } from "../../src/server/ai/extract-ai";
import { importText, importUpload } from "../../src/server/services/uploads";

vi.mock("../../src/server/ai/extract-ai", () => ({
  aiProviderStatus: () => ({ enabled: true, provider: "anthropic", model: "test-model" }),
  extractWithAi: vi.fn(async () => ({ candidates: [], dropped: 0, warnings: [] })),
}));

let db: DB;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(() => vi.mocked(extractWithAi).mockClear());

const email = "From: TA <ta@example.edu>\nDate: Mon, 30 Nov 2026 10:00:00 -0800\nSubject: [DEMO 202] Problem Set 5 extended\n\nProblem Set 5 is now due Friday, December 4 at 5:00 PM.";

async function aiUser() {
  const u = await createUser(db);
  await db.update(s.userSettings).set({ allowAiProcessing: true }).where(eq(s.userSettings.userId, u.id));
  return u;
}

describe("with AI help turned on", () => {
  it("does not send a pasted email to the AI provider", async () => {
    await importText(db, await aiUser(), { kind: "email", text: email });
    expect(extractWithAi).not.toHaveBeenCalled();
  });

  it("does not send an imported .eml file to the AI provider", async () => {
    await importUpload(db, await aiUser(), { kind: "auto", fileName: "extension.eml", bytes: Buffer.from(email) });
    expect(extractWithAi).not.toHaveBeenCalled();
  });

  it("uses AI for a manually imported email only with both permissions", async () => {
    const u = await aiUser();
    await db.update(s.userSettings).set({ allowAiForGmail: true }).where(eq(s.userSettings.userId, u.id));
    await importText(db, u, { kind: "email", text: email });
    expect(extractWithAi).toHaveBeenCalledTimes(1);
    await db.update(s.userSettings).set({ allowAiProcessing: false }).where(eq(s.userSettings.userId, u.id));
    await importUpload(db, u, { kind: "auto", fileName: "extension.eml", bytes: Buffer.from(email) });
    expect(extractWithAi).toHaveBeenCalledTimes(1);
  });

  it("still uses it for a pasted syllabus", async () => {
    await importText(db, await aiUser(), { kind: "syllabus", text: "DEMO 101 syllabus. Homework 1 is due Friday, December 4 at 5 PM." });
    expect(extractWithAi).toHaveBeenCalledTimes(1);
  });
});
