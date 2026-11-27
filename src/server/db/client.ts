import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;
/** Either the root database or a transaction handle — services accept both. */
export type Executor = DB;

const globalForDb = globalThis as unknown as { __dueReminderDb?: DB; __dueReminderPool?: pg.Pool };

export function createPgDb(url: string): { db: DB; pool: pg.Pool } {
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined,
  });
  const db = drizzlePg(pool, { schema }) as unknown as DB;
  return { db, pool };
}

/** Lazily-created singleton database (survives Next.js dev hot reloads). */
export function getDb(): DB {
  if (!globalForDb.__dueReminderDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env and configure PostgreSQL.");
    const { db, pool } = createPgDb(url);
    globalForDb.__dueReminderDb = db;
    globalForDb.__dueReminderPool = pool;
  }
  return globalForDb.__dueReminderDb;
}

/** Used by tests (PGlite) and scripts to inject a database. */
export function setDb(db: DB) {
  globalForDb.__dueReminderDb = db;
}

export async function closeDb() {
  await globalForDb.__dueReminderPool?.end();
  globalForDb.__dueReminderPool = undefined;
  globalForDb.__dueReminderDb = undefined;
}

export { schema };
