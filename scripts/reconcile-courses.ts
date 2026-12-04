/**
 * Report duplicate courses, or merge them with --apply (each merge is recorded in course_merges).
 * Usage: npm run db:reconcile-courses [-- --apply]
 */
import { loadEnv } from "./env";
import { closeDb, getDb } from "../src/server/db/client";
import { reconcileDuplicateCourses } from "../src/server/services/course-reconcile";

loadEnv();
const apply = process.argv.includes("--apply");
const r = await reconcileDuplicateCourses(getDb(), { dryRun: !apply });
console.log(`${apply ? "merged" : "would merge"}: ${r.groups} groups, ${r.merged} courses, ${r.movedTasks} tasks moved`);
for (const s of r.skipped) console.log(`left alone: ${s.courses} courses (${s.reason})`);
await closeDb();
