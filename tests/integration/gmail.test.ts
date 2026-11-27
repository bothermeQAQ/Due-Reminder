import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import { json, startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { buildGmailQuery, DEFAULT_GMAIL_FILTERS } from "../../src/server/adapters/gmail";
import { disconnectIntegration, runSync } from "../../src/server/services/integrations";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let google: Awaited<ReturnType<typeof startMockServer>>;
let refreshMode: "ok" | "invalid_grant" = "ok";
let revoked: string[] = [];
let queries: string[] = [];
const raw = (f: string) => readFileSync(`tests/fixtures/emails/${f}`).toString("base64url");
const MESSAGES: Record<string, string> = { m1: raw("extension-with-quote.eml"), m2: raw("canvas-created.eml"), m3: raw("gradescope-receipt.eml") };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  google = await startMockServer((req, res, body) => {
    const url = new URL(req.url!, google.url);
    if (url.pathname === "/token") {
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "refresh_token" && refreshMode === "invalid_grant") return json(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
      return json(res, 200, { access_token: "fresh-access", expires_in: 3599, scope: "https://www.googleapis.com/auth/gmail.readonly", token_type: "Bearer" });
    }
    if (url.pathname === "/revoke") {
      revoked.push(new URLSearchParams(body).get("token") ?? "");
      return json(res, 200, {});
    }
    if (req.headers.authorization !== "Bearer fresh-access") return json(res, 401, { error: { code: 401 } });
    if (url.pathname === "/gmail/v1/users/me/messages") {
      queries.push(url.searchParams.get("q") ?? "");
      return json(res, 200, { messages: [{ id: "m3", threadId: "t3" }, { id: "m2", threadId: "t2" }, { id: "m1", threadId: "t1" }], resultSizeEstimate: 3 });
    }
    const m = url.pathname.match(/\/gmail\/v1\/users\/me\/messages\/(\w+)$/);
    if (m && MESSAGES[m[1]]) return json(res, 200, { id: m[1], threadId: "t", raw: MESSAGES[m[1]] });
    json(res, 404, {});
  });
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  process.env.GOOGLE_OAUTH_TOKEN_URL = `${google.url}/token`;
  process.env.GOOGLE_OAUTH_REVOKE_URL = `${google.url}/revoke`;
  process.env.GMAIL_API_BASE = google.url;
});
afterAll(async () => {
  await google.close();
  await close();
});

describe("Gmail query building", () => {
  it("filters server-side by senders, courses, labels and time — never the whole mailbox", () => {
    const q = buildGmailQuery({ ...DEFAULT_GMAIL_FILTERS, courses: ["DSC 190"], labels: ["School"] }, 1764000000);
    expect(q).toContain("from:instructure.com");
    expect(q).toContain('"DSC 190"');
    expect(q).toContain("DSC190");
    expect(q).toContain("label:School");
    expect(q).toContain("after:1764000000");
    expect(q).toContain("-in:spam");
  });
});

describe("Gmail sync (mock Google APIs)", () => {
  let userId: string;
  let integId: string;
  beforeEach(async () => {
    refreshMode = "ok";
    revoked = [];
    queries = [];
    userId = (await createUser(db)).id;
    [{ id: integId }] = await db
      .insert(s.integrations)
      .values({ userId, kind: "gmail", label: "Gmail", status: "connected", config: { email: "student@ucsd.edu", filters: { ...DEFAULT_GMAIL_FILTERS, courses: ["DSC 190", "MATH 18"] } }, secretEnc: encryptJson({ accessToken: "expired", refreshToken: "refresh-1", expiresAt: Date.now() - 1000 }) })
      .returning();
  });

  it("refreshes the token, processes matching messages oldest-first, and records only metadata", async () => {
    // Existing task from Canvas: Assignment 08 due Friday Nov 27 11:59 PM.
    await ingestCandidates(db, userId, [{ sourceType: "canvas_ics", externalId: "event-assignment-8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: "2026-11-28T07:59:00Z", dateStatus: "confirmed", evidence: "feed", confidence: 0.97, evidenceAt: "2026-11-01T00:00:00Z", extractor: "structured" }]);
    const r = await runSync(db, integId, userId, "manual");
    expect(r.status).toBe("ok");
    expect(r.stats.messagesProcessed).toBe(3);
    const tasks = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    const a8 = tasks.find((t) => t.title === "Assignment 08")!;
    expect(a8.dueAt?.toISOString()).toBe("2026-11-30T07:59:00.000Z"); // extension applied, time inherited
    expect(tasks.find((t) => t.title === "Project Proposal")?.dueAt?.toISOString()).toBe("2026-11-07T07:59:00.000Z");
    const changes = await db.select().from(s.taskChanges).where(eq(s.taskChanges.taskId, a8.id));
    expect(changes[0].sourceType).toBe("gmail");
    const processed = await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, integId));
    expect(processed).toHaveLength(3);
    expect(Object.keys(processed[0])).not.toContain("body");
    const src = await db.select().from(s.taskSources).where(eq(s.taskSources.taskId, a8.id));
    expect(src.find((x) => x.sourceType === "gmail")?.sourceUrl).toContain("mail.google.com");
    // incremental: second sync skips already-processed messages
    const r2 = await runSync(db, integId, userId, "manual");
    expect(r2.stats.messagesProcessed).toBe(0);
    expect(queries[1]).toMatch(/after:\d+/);
  });

  it("flags revoked authorization (invalid_grant) as 'authorization_required'", async () => {
    refreshMode = "invalid_grant";
    const r = await runSync(db, integId, userId, "auto");
    expect(r.status).toBe("error");
    const [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
    expect(i.status).toBe("authorization_required");
    expect(i.lastError).toMatch(/invalid_grant|revoked/);
  });

  it("disconnect revokes the Google grant and can delete Gmail-derived data", async () => {
    await runSync(db, integId, userId, "manual");
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).length).toBeGreaterThan(0);
    const r = await disconnectIntegration(db, userId, integId, true);
    expect(r.revoked).toBe(true);
    expect(revoked).toContain("refresh-1");
    expect(await db.select().from(s.integrations).where(eq(s.integrations.id, integId))).toHaveLength(0);
    expect(await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, integId))).toHaveLength(0);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).toHaveLength(0);
  });
});
