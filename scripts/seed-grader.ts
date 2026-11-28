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
try {
  await db.transaction(async (tx) => {
    // A collision with an ordinary account must leave that account and all its tasks intact.
    await tx.delete(users).where(sql`lower(${users.email}) = ${email.toLowerCase()} and ${users.isDemo} and ${users.demoExpiresAt} is null`);
    await createDemoUser(tx, { email, password, persistent: true });
  });
  console.log("✔ persistent reviewer demo ready");
} finally {
  await closeDb();
}
