/** Apply SQL migrations in ./drizzle to DATABASE_URL, then repair duplicate courses. Usage: npm run db:migrate */
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadEnv } from "./env";
import { closeDb, getDb } from "../src/server/db/client";
import { reconcileDuplicateCourses } from "../src/server/services/course-reconcile";

loadEnv();
const db = getDb();
await migrate(db as never, { migrationsFolder: "drizzle" });
console.log("✔ migrations applied");
// Idempotent: merges duplicate courses older imports created (each merge is recorded in
// course_merges first). A failure here is logged and doesn't stop the app from starting.
try {
  const r = await reconcileDuplicateCourses(db);
  if (r.groups) console.log(`✔ duplicate courses: ${r.groups} groups, ${r.merged} merged, ${r.movedTasks} tasks moved${r.skipped.length ? `, left alone: ${r.skipped.map((s) => `${s.courses} (${s.reason})`).join(", ")}` : ""}`);
} catch (e) {
  console.error("duplicate course repair failed:", e instanceof Error ? e.message : e);
}
await closeDb();
