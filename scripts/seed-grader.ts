/**
 * (Re)create a persistent, clearly-labelled demo account for graders/reviewers.
 * Its sample data is regenerated relative to "now" every time this runs (e.g. from a daily cron).
 * Usage: GRADER_EMAIL=grader@demo.local GRADER_PASSWORD='…' npm run seed:grader
 */
import { sql } from "drizzle-orm";
import { loadEnv } from "./env";
loadEnv();
const { getDb, closeDb } = await import("../src/server/db/client");
const { users } = await import("../src/server/db/schema");
const { createDemoUser } = await import("../src/server/services/demo");

const email = process.env.GRADER_EMAIL;
const password = process.env.GRADER_PASSWORD;
if (!email || !password || password.length < 10) {
  console.error("Set GRADER_EMAIL and GRADER_PASSWORD (10+ chars).");
  process.exit(1);
}
const db = getDb();
await db.delete(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
const u = await createDemoUser(db, { email, password, persistent: true });
console.log(`✔ grader demo account ready: ${u.email} (demo data generated relative to ${new Date().toISOString()})`);
await closeDb();
