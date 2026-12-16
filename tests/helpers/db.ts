/** In-process PostgreSQL (PGlite) with the real migrations applied — used by integration tests. */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../../src/server/db/schema";
import { setDb, type DB } from "../../src/server/db/client";

export async function createTestDb(): Promise<{ db: DB; close: () => Promise<void> }> {
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as DB;
  await migrate(db as never, { migrationsFolder: "drizzle" });
  setDb(db);
  return { db, close: () => client.close() };
}

export async function createUser(db: DB, email = `u${Math.random().toString(36).slice(2, 8)}@example.edu`, opts: { isDemo?: boolean; timezone?: string; verified?: boolean } = {}) {
  const [u] = await db
    .insert(schema.users)
    .values({ email, name: email.split("@")[0], timezone: opts.timezone ?? "America/Los_Angeles", isDemo: opts.isDemo ?? false, emailVerifiedAt: opts.verified ? new Date() : null })
    .returning();
  await db.insert(schema.userSettings).values({ userId: u.id });
  return u;
}
