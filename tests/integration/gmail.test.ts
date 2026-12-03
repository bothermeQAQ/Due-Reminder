import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import { json, startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { buildGmailQuery, DEFAULT_GMAIL_FILTERS } from "../../src/server/adapters/gmail";
import { disconnectIntegration, finishGmailOAuth, runSync, startGmailOAuth } from "../../src/server/services/integrations";
import { ingestCandidates } from "../../src/server/engine/ingest";
import { decryptJson, encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let google: Awaited<ReturnType<typeof startMockServer>>;
let refreshMode: "ok" | "invalid_grant" = "ok";
let revoked: string[] = [];
let queries: string[] = [];
/** Newest first, like Gmail. */
let inbox: string[] = ["m3", "m2", "m1"];
let failIds = new Set<string>();
let profileEmail = "student@ucsd.edu";
const filler = (n: number) =>
  Buffer.from(`From: Course Staff <staff@ucsd.edu>\r\nTo: student@ucsd.edu\r\nSubject: DSC 190 announcement ${n}\r\nDate: Mon, 16 Nov 2026 10:00:00 -0800\r\nMessage-ID: <filler-${n}@ucsd.edu>\r\n\r\nWeekly notes ${n}. Nothing due.\r\n`).toString("base64url");
const raw = (f: string) => readFileSync(`tests/fixtures/emails/${f}`).toString("base64url");
const forumEmail = (from: string, id: string) =>
  Buffer.from(`From: Ed Discussion <${from}>\r\nTo: student@ucsd.edu\r\nSubject: [DSC 190] Announcement: Assignment 08 extended\r\nDate: Mon, 23 Nov 2026 10:00:00 -0800\r\nMessage-ID: <${id}@edstem.org>\r\n\r\nAssignment 08 is extended to Monday, November 30 at 11:59 PM. Quiz 4 is cancelled.\r\n\r\nView post on Ed: https://edstem.org/us/courses/1/discussion/2\r\n`).toString("base64url");
const MESSAGES: Record<string, string> = { m1: raw("extension-with-quote.eml"), m2: raw("canvas-created.eml"), m3: raw("gradescope-receipt.eml"), ed1: forumEmail("notification@us.edstem.org", "ed1") };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  google = await startMockServer((req, res, body) => {
    const url = new URL(req.url!, google.url);
    if (url.pathname === "/token") {
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "refresh_token" && refreshMode === "invalid_grant") return json(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
      // A first consent returns a refresh token; a repeat consent for the same account may not.
      const refresh = p.get("grant_type") === "authorization_code" && p.get("code") === "code-with-refresh" ? { refresh_token: "refresh-B" } : {};
      return json(res, 200, { access_token: "fresh-access", expires_in: 3599, scope: "https://www.googleapis.com/auth/gmail.readonly", token_type: "Bearer", ...refresh });
    }
    if (url.pathname === "/revoke") {
      revoked.push(new URLSearchParams(body).get("token") ?? "");
      return json(res, 200, {});
    }
    if (req.headers.authorization !== "Bearer fresh-access") return json(res, 401, { error: { code: 401 } });
    if (url.pathname === "/gmail/v1/users/me/profile") return json(res, 200, { emailAddress: profileEmail });
    if (url.pathname === "/gmail/v1/users/me/messages") {
      queries.push(url.searchParams.get("q") ?? "");
      const size = Number(url.searchParams.get("maxResults") ?? 100);
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const page = inbox.slice(start, start + size).map((id) => ({ id, threadId: `t-${id}` }));
      return json(res, 200, { messages: page, resultSizeEstimate: inbox.length, ...(start + size < inbox.length ? { nextPageToken: String(start + size) } : {}) });
    }
    const m = url.pathname.match(/\/gmail\/v1\/users\/me\/messages\/([\w-]+)$/);
    if (m && failIds.has(m[1])) return json(res, 500, { error: { code: 500, message: "backend error" } });
    if (m && MESSAGES[m[1]]) return json(res, 200, { id: m[1], threadId: "t", raw: MESSAGES[m[1]] });
    const f = m?.[1].match(/^f(\d+)$/);
    if (f) return json(res, 200, { id: m![1], threadId: "t", raw: filler(Number(f[1])) });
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
    // Class forums email their posts; those notifications are course mail too.
    expect(q).toContain("from:edstem.org");
    expect(q).toContain("from:piazza.com");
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
    inbox = ["m3", "m2", "m1"];
    failIds = new Set();
    profileEmail = "student@ucsd.edu";
    delete process.env.GMAIL_MAX_PER_RUN;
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

  it("picks up an Ed Discussion email but never lets a forum post move a deadline without review", async () => {
    await ingestCandidates(db, userId, [{ sourceType: "canvas_ics", externalId: "event-assignment-8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: "2026-11-28T07:59:00Z", dateStatus: "confirmed", evidence: "feed", confidence: 0.97, evidenceAt: "2026-11-01T00:00:00Z", extractor: "structured" }]);
    inbox = ["ed1"];
    const r = await runSync(db, integId, userId, "manual");
    expect(r.status).toBe("ok");
    expect(r.stats.applied ?? 0).toBe(0);
    const [a8] = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
    expect(a8.dueAt?.toISOString()).toBe("2026-11-28T07:59:00.000Z");
    const items = await db.select().from(s.importItems).innerJoin(s.importBatches, eq(s.importItems.batchId, s.importBatches.id)).where(eq(s.importBatches.userId, userId));
    const found = items.map((i) => i.import_items.candidate as { title: string; dueAt?: string | null; intent?: string; sourceLabel?: string; evidenceLocation?: { forum?: string } });
    const a8Item = found.find((c) => c.title === "Assignment 08")!;
    expect(a8Item).toMatchObject({ intent: "extension", evidenceLocation: { forum: "Ed Discussion" } });
    expect(Date.parse(a8Item.dueAt!)).toBe(Date.parse("2026-12-01T07:59:00Z"));
    expect(found.find((c) => c.title === "Assignment 08")?.sourceLabel).toMatch(/^Ed Discussion email: /);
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

  it("reads a backlog bigger than one run over several runs without skipping any email", async () => {
    process.env.GMAIL_MAX_PER_RUN = "5";
    inbox = Array.from({ length: 12 }, (_, i) => `f${12 - i}`); // f12 (newest) … f1
    const r1 = await runSync(db, integId, userId, "manual");
    expect(r1.stats).toMatchObject({ messagesMatched: 12, messagesProcessed: 5, messagesRemaining: 7 });
    let [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
    expect(i.cursor.lastSyncEpoch).toBeUndefined(); // the "read up to" point doesn't move past unread mail
    expect(i.lastError).toMatch(/7 more matching emails/);
    expect(i.nextSyncAt!.getTime()).toBeLessThan(Date.now() + 5 * 60_000); // continues soon
    // Oldest first.
    const first = await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, integId));
    expect(first.map((p) => p.messageId).sort()).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    await runSync(db, integId, userId, "auto");
    const r3 = await runSync(db, integId, userId, "auto");
    expect(r3.stats).toMatchObject({ messagesProcessed: 2, messagesRemaining: 0 });
    [i] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
    expect(typeof i.cursor.lastSyncEpoch).toBe("number");
    expect(await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, integId))).toHaveLength(12);
  });

  it("a failure mid-run marks nothing as read, so the next run still applies every email", async () => {
    await ingestCandidates(db, userId, [{ sourceType: "canvas_ics", externalId: "event-assignment-8", title: "Assignment 08", type: "assignment", course: { code: "DSC 190" }, dueAt: "2026-11-28T07:59:00Z", dateStatus: "confirmed", evidence: "feed", confidence: 0.97, evidenceAt: "2026-11-01T00:00:00Z", extractor: "structured" }]);
    failIds = new Set(["m2"]); // m1 (the extension) is read first, then m2 fails
    expect((await runSync(db, integId, userId, "auto")).status).toBe("error");
    expect(await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, integId))).toHaveLength(0);
    failIds = new Set();
    expect((await runSync(db, integId, userId, "auto")).status).toBe("ok");
    const a8 = (await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).find((t) => t.title === "Assignment 08")!;
    expect(a8.dueAt?.toISOString()).toBe("2026-11-30T07:59:00.000Z");
    expect(await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, integId))).toHaveLength(3);
  });

  it("connecting a different Google account makes a separate connection with its own token and history", async () => {
    await runSync(db, integId, userId, "manual");
    const [user] = await db.select().from(s.users).where(eq(s.users.id, userId));
    const stateOf = async () => new URL(await startGmailOAuth(db, user)).searchParams.get("state")!;
    // Different account, Google sends no refresh token: refuse rather than borrow the old one.
    profileEmail = "someone.else@gmail.com";
    await expect(finishGmailOAuth(db, user, "code-plain", await stateOf())).rejects.toThrow(/offline access/);
    // Different account with its own refresh token: a new connection, fresh cursor, nothing marked read.
    const newId = await finishGmailOAuth(db, user, "code-with-refresh", await stateOf());
    expect(newId).not.toBe(integId);
    const [fresh] = await db.select().from(s.integrations).where(eq(s.integrations.id, newId));
    expect(decryptJson<{ refreshToken: string }>(fresh.secretEnc)!.refreshToken).toBe("refresh-B");
    expect(fresh.cursor).toEqual({});
    expect(await db.select().from(s.processedMessages).where(eq(s.processedMessages.integrationId, newId))).toHaveLength(0);
    // The original account's connection is untouched.
    const [orig] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
    expect(decryptJson<{ refreshToken: string }>(orig.secretEnc)!.refreshToken).toBe("refresh-1");
    expect(typeof orig.cursor.lastSyncEpoch).toBe("number");
    // Reconnecting the same account without a new refresh token keeps its own token and history.
    profileEmail = "Student@UCSD.edu";
    const sameId = await finishGmailOAuth(db, user, "code-plain", await stateOf());
    expect(sameId).toBe(integId);
    const [again] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
    expect(decryptJson<{ refreshToken: string }>(again.secretEnc)!.refreshToken).toBe("refresh-1");
    expect(again.cursor.lastSyncEpoch).toBe(orig.cursor.lastSyncEpoch);
  });
});

describe("Delete all tasks, then sync again", () => {
  it("re-reads the Gmail look-back window instead of only newer mail", async () => {
    const { deleteAllTaskData } = await import("../../src/server/services/accounts");
    const userId = (await createUser(db)).id;
    const [{ id }] = await db
      .insert(s.integrations)
      .values({ userId, kind: "gmail", label: "Gmail", status: "connected", config: { email: "student@ucsd.edu", filters: { ...DEFAULT_GMAIL_FILTERS, courses: ["DSC 190", "MATH 18"] } }, secretEnc: encryptJson({ accessToken: "expired", refreshToken: "refresh-1", expiresAt: Date.now() - 1000 }) })
      .returning();
    await runSync(db, id, userId, "manual");
    const before = (await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).length;
    expect(before).toBeGreaterThan(0);
    await deleteAllTaskData(db, userId);
    const [reset] = await db.select().from(s.integrations).where(eq(s.integrations.id, id));
    expect(reset.cursor).toEqual({});
    const r = await runSync(db, id, userId, "manual");
    expect(r.stats.messagesProcessed).toBe(3);
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).length).toBe(before);
  });
});
