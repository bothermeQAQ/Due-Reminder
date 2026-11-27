/** Apply SQL migrations in ./drizzle to DATABASE_URL. Usage: npm run db:migrate */
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadEnv } from "./env";
import { closeDb, getDb } from "../src/server/db/client";

loadEnv();
const db = getDb();
await migrate(db as never, { migrationsFolder: "drizzle" });
console.log("✔ migrations applied");
await closeDb();
