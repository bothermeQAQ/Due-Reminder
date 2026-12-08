/**
 * Canvas through institutional OAuth (mock Canvas): read-only scopes, no grades, token refresh,
 * reconnect without duplicates, revocation on disconnect and deletion, and per-student isolation.
 * The mock stands in for a school's Canvas; no real Canvas or developer key is involved.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import { json, startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { CANVAS_OAUTH_SCOPES, CanvasClient, canvasAuthorizeUrl, plannerStatusOf, syncCanvasApi } from "../../src/server/adapters/canvas-api";
import { canvasInstitutions, connectCanvasToken, disconnectIntegration, finishCanvasOAuth, runSync, startCanvasOAuth } from "../../src/server/services/integrations";
import { deleteAccount } from "../../src/server/services/accounts";
import { decryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>>;
const revoked: string[] = [];
let issued = 0;
const savedConfig = process.env.CANVAS_OAUTH_CONFIG;

/** Each student sees only their own course and flags. */
const STUDENTS: Record<string, { course: string; status: Record<string, unknown> }> = {
  alice: { course: "101", status: { submitted: true, graded: true, late: false } },
  bob: { course: "202", status: { submitted: false, missing: true } },
};

function studentFor(auth: string | undefined): string | null {
  const m = auth?.match(/^Bearer access-(alice|bob)-\d+$/);
  return m ? m[1] : null;
}

beforeAll(async () => {
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
  ({ db, close } = await createTestDb());
  srv = await startMockServer((req, res, body) => {
    const url = new URL(req.url!, srv.url);
    const p = url.pathname;
    if (p === "/login/oauth2/token" && req.method === "POST") {
      const f = new URLSearchParams(body);
      if (f.get("client_secret") !== "canvas-secret") return json(res, 401, { error: "invalid_client" });
      const who = f.get("grant_type") === "refresh_token" ? f.get("refresh_token")!.replace("refresh-", "") : f.get("code")!.replace("code-", "");
      issued++;
      return json(res, 200, { access_token: `access-${who}-${issued}`, refresh_token: `refresh-${who}`, expires_in: 3600, token_type: "Bearer" });
    }
    if (p === "/login/oauth2/token" && req.method === "DELETE") {
      revoked.push(req.headers.authorization ?? "");
      return json(res, 200, {});
    }
    const who = studentFor(req.headers.authorization);
    if (!who) return json(res, 401, { errors: [{ message: "Invalid access token." }] });
    const mine = STUDENTS[who];
    if (p === "/api/v1/users/self") return json(res, 200, { id: who, name: who });
    if (p === "/api/v1/courses") return json(res, 200, [{ id: mine.course, name: `Course ${mine.course}`, course_code: `C${mine.course}`, term: { name: "Fall 2026" } }]);
    if (p === `/api/v1/courses/${mine.course}/assignments`) {
      // Canvas would include grades with a submission; the OAuth connection must never ask.
      if (url.searchParams.getAll("include[]").length) return json(res, 400, { errors: [{ message: "include not expected" }] });
      return json(res, 200, [{ id: `${mine.course}1`, name: "Problem Set 1", description: "<p>Questions 1-4</p>", due_at: "2026-12-10T07:59:00Z", lock_at: null, unlock_at: null, html_url: `${srv.url}/a`, submission_types: ["online_upload"] }]);
    }
    if (p === `/api/v1/courses/${mine.course}/quizzes`) return json(res, 200, [{ id: "q1", title: "Quiz 1", due_at: "2026-12-12T07:59:00Z", lock_at: null, unlock_at: null, html_url: `${srv.url}/q`, assignment_id: null }]);
    if (p === "/api/v1/calendar_events") return json(res, 200, [{ id: `e${mine.course}`, title: "Final Exam", start_at: "2026-12-15T16:00:00Z", end_at: "2026-12-15T19:00:00Z", html_url: `${srv.url}/e`, context_code: `course_${mine.course}` }]);
    if (p === "/api/v1/planner/items") return json(res, 200, [{ plannable_type: "assignment", plannable_id: `${mine.course}1`, submissions: mine.status }]);
    json(res, 404, { errors: [{ message: "not found" }] });
  });
  process.env.CANVAS_OAUTH_CONFIG = JSON.stringify([{ baseUrl: srv.url, name: "Test University", clientId: "10000000000001", clientSecret: "canvas-secret" }]);
});

afterAll(async () => {
  if (savedConfig === undefined) delete process.env.CANVAS_OAUTH_CONFIG;
  else process.env.CANVAS_OAUTH_CONFIG = savedConfig;
  await srv.close();
  await close();
});

async function connect(student: "alice" | "bob", userId?: string) {
  const user = userId ? (await db.select().from(s.users).where(eq(s.users.id, userId)))[0] : await createUser(db);
  const url = new URL(await startCanvasOAuth(db, user, srv.url));
  const id = await finishCanvasOAuth(db, user, `code-${student}`, url.searchParams.get("state")!);
  return { user, id, url };
}

describe("Canvas OAuth scopes and requests", () => {
  it("asks only for read-only endpoints, and lists the school without its secret", () => {
    const u = new URL(canvasAuthorizeUrl({ baseUrl: "https://canvas.example.edu", clientId: "1", clientSecret: "x" }, "https://app.example/cb", "st"));
    const scopes = u.searchParams.get("scope")!.split(" ");
    expect(scopes).toEqual(CANVAS_OAUTH_SCOPES);
    expect(scopes.every((x) => x.startsWith("url:GET|/api/v1/"))).toBe(true);
    expect(scopes.join(" ")).not.toMatch(/grade|submission|conversation|enrollment|users\/:user_id\/(courses|enrollments)|POST|PUT|DELETE/);
    expect(canvasInstitutions()).toEqual([{ baseUrl: srv.url, name: "Test University" }]);
    expect(JSON.stringify(canvasInstitutions())).not.toContain("canvas-secret");
  });

  it("reads submission status from yes/no flags, never grades, announcements or syllabus bodies", async () => {
    const before = srv.hits.length;
    const client = new CanvasClient({ baseUrl: srv.url, getAccessToken: async () => "access-alice-0", allowPrivateForTests: true, sleep: async () => {} });
    const r = await syncCanvasApi(client, srv.url, { timezone: "America/Los_Angeles", now: new Date("2026-12-01T00:00:00Z"), minimal: true });
    const hits = srv.hits.slice(before);
    expect(hits.some((h) => /include%5B%5D=submission|include\[\]=submission|syllabus_body|announcements/.test(h))).toBe(false);
    expect(r.candidates.find((c) => c.externalId === "assignment:1011")).toMatchObject({ submissionStatus: "graded", description: "Questions 1-4" });
    expect(r.candidates.map((c) => c.externalId).sort()).toEqual(["assignment:1011", "event:e101", "quiz:q1"]);
    expect(plannerStatusOf({ submitted: true, late: true })).toBe("late");
    expect(plannerStatusOf({ missing: true })).toBe("missing");
    expect(plannerStatusOf({ excused: true, submitted: true })).toBe("excused");
    expect(plannerStatusOf(false)).toBe("unknown");
  });
});

describe("Canvas OAuth connection lifecycle", () => {
  it("stores the grant encrypted, syncs, refreshes an expired token, and reconnects without a duplicate", async () => {
    const { user, id, url } = await connect("alice");
    expect(url.searchParams.get("scope")).toBe(CANVAS_OAUTH_SCOPES.join(" "));
    const [row] = await db.select().from(s.integrations).where(eq(s.integrations.id, id));
    expect(row).toMatchObject({ kind: "canvas_api", label: "Canvas (Test University)", config: { baseUrl: srv.url, mode: "oauth" } });
    expect(row.secretEnc).not.toContain("access-alice");
    expect((await runSync(db, id, user.id, "manual")).status).toBe("ok");
    const tasks = await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id));
    expect(tasks.map((t) => t.title).sort()).toEqual(["Final Exam", "Problem Set 1", "Quiz 1"]);
    expect(tasks.find((t) => t.title === "Problem Set 1")?.submissionStatus).toBe("graded");

    // Expire the access token: the next sync refreshes it first.
    const secret = decryptJson<{ expiresAt: number }>(row.secretEnc)!;
    const { encryptJson } = await import("../../src/server/security/crypto");
    await db.update(s.integrations).set({ secretEnc: encryptJson({ ...secret, expiresAt: Date.now() - 1000 }) }).where(eq(s.integrations.id, id));
    const refreshCalls = issued;
    expect((await runSync(db, id, user.id, "manual")).status).toBe("ok");
    expect(issued).toBe(refreshCalls + 1);

    // Reconnecting the same Canvas updates the connection, keeps its tasks, and revokes the replaced grant.
    const again = await connect("alice", user.id);
    expect(again.id).toBe(id);
    expect(await db.select().from(s.integrations).where(eq(s.integrations.userId, user.id))).toHaveLength(1);
    expect(revoked.length).toBeGreaterThan(0);
    expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, user.id))).length).toBe(3);
  });

  it("keeps each student's Canvas data to themselves", async () => {
    const a = await connect("alice");
    const b = await connect("bob");
    await runSync(db, a.id, a.user.id, "manual");
    await runSync(db, b.id, b.user.id, "manual");
    const bobTasks = await db.select().from(s.tasks).where(eq(s.tasks.userId, b.user.id));
    expect(bobTasks.find((t) => t.title === "Problem Set 1")?.submissionStatus).toBe("missing");
    expect(bobTasks.every((t) => !/101/.test(JSON.stringify(t.url)))).toBe(true);
    const aliceTasks = await db.select().from(s.tasks).where(eq(s.tasks.userId, a.user.id));
    expect(aliceTasks.find((t) => t.title === "Problem Set 1")?.submissionStatus).toBe("graded");
    // Nothing from a private Canvas connection is published to the shared course cache.
    expect(await db.select().from(s.publicSources)).toHaveLength(0);
  });

  it("revokes on disconnect and on account deletion, and refuses a state from another student", async () => {
    const a = await connect("alice");
    const n = revoked.length;
    await disconnectIntegration(db, a.user.id, a.id, false);
    expect(revoked.length).toBe(n + 1);

    const b = await connect("bob");
    const n2 = revoked.length;
    await deleteAccount(db, b.user.id);
    expect(revoked.length).toBe(n2 + 1);

    const victim = await createUser(db);
    const attacker = await createUser(db);
    const state = new URL(await startCanvasOAuth(db, attacker, srv.url)).searchParams.get("state")!;
    await expect(finishCanvasOAuth(db, victim, "code-alice", state)).rejects.toThrow(/expired or invalid/);
    expect(await db.select().from(s.integrations).where(eq(s.integrations.userId, victim.id))).toHaveLength(0);
  });

  it("no longer accepts personal access tokens, and stays unavailable without a key", async () => {
    await expect(connectCanvasToken()).rejects.toMatchObject({ status: 410, code: "token_retired" });
    const saved = process.env.CANVAS_OAUTH_CONFIG;
    delete process.env.CANVAS_OAUTH_CONFIG;
    try {
      expect(canvasInstitutions()).toEqual([]);
      await expect(startCanvasOAuth(db, await createUser(db), "https://canvas.ucsd.edu")).rejects.toMatchObject({ code: "awaiting_approval" });
    } finally {
      process.env.CANVAS_OAUTH_CONFIG = saved;
    }
  });
});
