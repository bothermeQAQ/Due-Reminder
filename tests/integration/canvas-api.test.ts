import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import { json, startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { CanvasClient, syncCanvasApi } from "../../src/server/adapters/canvas-api";
import { runSync } from "../../src/server/services/integrations";
import { encryptJson } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>>;
let tokenValid = true;
let throttleOnce = true;
let hw2Due = "2026-12-04T07:59:00Z";

beforeAll(async () => {
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
  ({ db, close } = await createTestDb());
  srv = await startMockServer((req, res) => {
    const auth = req.headers.authorization;
    if (!tokenValid || auth !== "Bearer good-token") {
      res.writeHead(401, { "www-authenticate": 'Bearer realm="canvas-lms"', "content-type": "application/json" });
      return res.end(JSON.stringify({ errors: [{ message: "Invalid access token." }] }));
    }
    const url = new URL(req.url!, srv.url);
    const p = url.pathname;
    if (p === "/api/v1/users/self") return json(res, 200, { id: "1", name: "Test Student" });
    if (p === "/api/v1/courses") return json(res, 200, [{ id: "77", name: "DSC 190 - Tools of the Trade", course_code: "DSC190_FA26_A00", syllabus_body: "<p>Midterm Exam: Thursday, October 29 at 5:00 PM</p>" }]);
    if (p === "/api/v1/courses/77/assignments") {
      if (throttleOnce) {
        throttleOnce = false;
        res.writeHead(403, { "content-type": "text/plain" });
        return res.end("403 Forbidden (Rate Limit Exceeded)");
      }
      if (url.searchParams.get("page") !== "2") {
        return json(
          res,
          200,
          [{ id: "501", name: "Homework 1", due_at: "2026-10-07T06:59:00Z", lock_at: "2026-10-09T06:59:00Z", unlock_at: "2026-09-30T07:00:00Z", html_url: `${srv.url}/courses/77/assignments/501`, submission_types: ["online_upload"], submission: { workflow_state: "graded", submitted_at: "2026-10-06T20:00:00Z" } }],
          { link: `<${srv.url}/api/v1/courses/77/assignments?page=2&per_page=100>; rel="next"` },
        );
      }
      return json(res, 200, [
        { id: "502", name: "Homework 2", due_at: hw2Due, lock_at: null, unlock_at: null, html_url: `${srv.url}/courses/77/assignments/502`, submission_types: ["external_tool"], external_tool_tag_attributes: { url: "https://www.gradescope.com/courses/1410894/assignments/9002" }, submission: { workflow_state: "unsubmitted", missing: false } },
        { id: "503", name: "Roll Call Attendance", due_at: null, lock_at: null, unlock_at: null, html_url: "x", submission_types: ["none"] },
      ]);
    }
    if (p === "/api/v1/courses/77/quizzes") return json(res, 200, [{ id: "9", title: "Quiz 1", due_at: "2026-10-03T00:00:00Z", lock_at: null, unlock_at: null, html_url: `${srv.url}/courses/77/quizzes/9`, assignment_id: null }]);
    if (p === "/api/v1/calendar_events") return json(res, 200, [{ id: "e1", title: "Midterm Exam", start_at: "2026-10-30T00:00:00Z", end_at: "2026-10-30T01:20:00Z", html_url: "x", context_code: "course_77" }, { id: "e2", title: "Lecture 5", start_at: "2026-10-08T00:00:00Z", end_at: null, html_url: "x", context_code: "course_77" }]);
    if (p === "/api/v1/announcements") return json(res, 200, [{ id: "a1", title: "Homework 2 extended", message: "<p>Homework 2 has been extended to Sunday, December 6 at 11:59 PM.</p>", posted_at: "2026-11-30T18:00:00Z", html_url: "x", context_code: "course_77" }]);
    json(res, 404, { errors: [{ message: "not found" }] });
  });
});
afterAll(async () => {
  await srv.close();
  await close();
});

describe("Canvas REST API adapter (mock Canvas server)", () => {
  it("follows pagination, retries after throttling, maps submission & Gradescope links", async () => {
    const client = new CanvasClient({ baseUrl: srv.url, getAccessToken: async () => "good-token", allowPrivateForTests: true, sleep: async () => {} });
    const r = await syncCanvasApi(client, srv.url, { timezone: "America/Los_Angeles", now: new Date("2026-12-01T00:00:00Z") });
    const hw1 = r.candidates.find((c) => c.externalId === "assignment:501")!;
    expect(hw1).toMatchObject({ submissionStatus: "graded", lateDueAt: "2026-10-09T06:59:00Z", releaseAt: "2026-09-30T07:00:00Z" });
    const hw2 = r.candidates.find((c) => c.externalId === "assignment:502")!;
    expect(hw2.crossKeys).toContain("gradescope:assignment:9002");
    expect(hw2.sourceLabel).toMatch(/Gradescope-linked/);
    expect(r.candidates.some((c) => c.title === "Roll Call Attendance")).toBe(false);
    expect(r.candidates.find((c) => c.externalId === "quiz:9")?.type).toBe("quiz");
    expect(r.candidates.some((c) => c.externalId === "event:e2")).toBe(false); // lecture skipped
    expect(r.candidates.find((c) => c.externalId === "event:e1")?.type).toBe("midterm");
    // announcement extension extracted as a message-mode candidate
    const ann = r.candidates.find((c) => c.externalId.startsWith("announcement:a1"))!;
    expect(ann).toMatchObject({ title: "Homework 2", intent: "extension", dueAt: "2026-12-07T07:59:00Z" });
    expect(srv.hits.filter((h) => h.includes("/assignments")).length).toBe(3); // throttled + 2 pages
  });

  describe("sync service with an integration", () => {
    let userId: string;
    let integId: string;
    beforeEach(async () => {
      tokenValid = true;
      userId = (await createUser(db)).id;
      [{ id: integId }] = await db.insert(s.integrations).values({ userId, kind: "canvas_api", label: "Canvas", status: "connected", config: { baseUrl: srv.url, mode: "token" }, secretEnc: encryptJson({ mode: "token", accessToken: "good-token" }) }).returning();
    });

    it("imports tasks, routes announcement changes, and is idempotent on re-sync", async () => {
      const r1 = await runSync(db, integId, userId, "manual");
      expect(r1.status).toBe("ok");
      const tasks1 = await db.select().from(s.tasks).where(eq(s.tasks.userId, userId));
      expect(tasks1.map((t) => t.title).sort()).toEqual(["Homework 1", "Homework 2", "Midterm Exam", "Quiz 1"]);
      // Announcement (newer than assignment) extended HW2 → applied with history
      const hw2 = tasks1.find((t) => t.title === "Homework 2")!;
      expect(hw2.dueAt?.toISOString()).toBe("2026-12-07T07:59:00.000Z");
      const r2 = await runSync(db, integId, userId, "manual");
      expect(r2.stats.created).toBe(0);
      expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).length).toBe(4);
      const [integ] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
      expect(integ.status).toBe("connected");
      expect(integ.lastSyncedAt).not.toBeNull();
    });

    it("marks the integration 'authorization_required' when the token expires and keeps tasks", async () => {
      await runSync(db, integId, userId, "manual");
      tokenValid = false;
      const r = await runSync(db, integId, userId, "auto");
      expect(r.status).toBe("error");
      const [integ] = await db.select().from(s.integrations).where(eq(s.integrations.id, integId));
      expect(integ.status).toBe("authorization_required");
      expect(integ.nextSyncAt).toBeNull();
      expect((await db.select().from(s.tasks).where(eq(s.tasks.userId, userId))).length).toBe(4);
      const notes = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.kind, "sync_error")));
      expect(notes).toHaveLength(1);
    });

    it("refuses a concurrent sync of the same integration", async () => {
      await db.update(s.integrations).set({ lockedUntil: new Date(Date.now() + 60000) }).where(eq(s.integrations.id, integId));
      const r = await runSync(db, integId, userId, "manual");
      expect(r.status).toBe("busy");
    });
  });
});
