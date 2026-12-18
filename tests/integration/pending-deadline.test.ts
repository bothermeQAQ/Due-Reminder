import { DateTime } from "luxon";
import { expect, it } from "vitest";
import { extractDeadlines } from "@/server/core/extract";
import { tasks } from "@/server/db/schema";
import { routeCandidates } from "@/server/services/imports";
import { createTestDb, createUser } from "../helpers/db";

it("routes a pending due date to Review without scheduling a reminder for a release or a former due date", async () => {
  const { db, close } = await createTestDb();
  try {
    const user = await createUser(db);
    const { candidates } = extractDeadlines([
      { text: "Homework 3 released on Oct 12, due TBD." },
      { text: "Midterm exam date TBD (was October 18 at 5 PM)." },
    ], {
      reference: DateTime.fromISO("2026-09-21", { zone: user.timezone }), timezone: user.timezone,
      sourceType: "web", externalIdPrefix: "schedule", mode: "document",
    });
    const result = await routeCandidates(db, user.id, candidates, { sourceType: "web", label: "Course schedule" });
    expect(result).toMatchObject({ review: 2, applied: 0, created: 0 });
    expect(await db.select().from(tasks)).toHaveLength(0);
  } finally {
    await close();
  }
});
