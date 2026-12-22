/**
 * Class chat administrators, managed from the server only. Nothing in the web app or the API can
 * make someone an administrator: run this where DATABASE_URL points at the database.
 *
 *   npm run chat:admin -- list
 *   npm run chat:admin -- grant someone@school.edu
 *   npm run chat:admin -- revoke someone@school.edu
 *
 * Only a verified, non-demo account can be granted, and the role only works while its email stays
 * verified. CHAT_ADMIN_EMAILS (comma-separated) is the other way in and needs no database row;
 * revoke here does not remove an address listed there.
 */
import { and, eq, sql } from "drizzle-orm";
import { loadEnv } from "./env";
import { closeDb, getDb } from "../src/server/db/client";
import { staffRoles, users } from "../src/server/db/schema";
import { adminEmails } from "../src/server/community/access";
import { logAction } from "../src/server/community/util";

loadEnv();

const [command, raw] = process.argv.slice(2);
const usage = "Usage: npm run chat:admin -- list | grant <email> | revoke <email>";

async function main(): Promise<number> {
  const db = getDb();
  if (command === "list") {
    const rows = await db
      .select({ email: users.email, verified: users.emailVerifiedAt, since: staffRoles.createdAt, grantedBy: staffRoles.grantedBy })
      .from(staffRoles)
      .innerJoin(users, eq(users.id, staffRoles.userId))
      .where(eq(staffRoles.role, "platform_admin"))
      .orderBy(staffRoles.createdAt);
    for (const r of rows) console.log(`${r.email}\tsince ${r.since.toISOString().slice(0, 10)}\t${r.verified ? "" : "email not verified: inactive"}`);
    const env = [...adminEmails()];
    if (env.length) console.log(`CHAT_ADMIN_EMAILS: ${env.join(", ")}`);
    if (!rows.length && !env.length) console.log("No class chat administrators.");
    return 0;
  }
  if ((command !== "grant" && command !== "revoke") || !raw?.includes("@")) {
    console.error(usage);
    return 2;
  }
  const email = raw.trim().toLowerCase();
  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  if (!user) {
    console.error(`No account for ${email}. The person signs up and verifies their email first.`);
    return 1;
  }
  if (command === "grant") {
    if (user.isDemo || !user.emailVerifiedAt) {
      console.error(`${email} hasn't verified its email. Only verified accounts can be administrators.`);
      return 1;
    }
    const inserted = await db.insert(staffRoles).values({ userId: user.id, role: "platform_admin", grantedBy: "cli" }).onConflictDoNothing().returning({ userId: staffRoles.userId });
    if (inserted.length) await logAction(db, { actorId: null, action: "admin.grant", targetUserId: user.id, details: { via: "cli" } });
    console.log(inserted.length ? `✔ ${email} is a class chat administrator.` : `${email} already is.`);
    return 0;
  }
  const removed = await db
    .delete(staffRoles)
    .where(and(eq(staffRoles.userId, user.id), eq(staffRoles.role, "platform_admin")))
    .returning({ userId: staffRoles.userId });
  if (removed.length) await logAction(db, { actorId: null, action: "admin.revoke", targetUserId: user.id, details: { via: "cli" } });
  console.log(removed.length ? `✔ ${email} is no longer a class chat administrator.` : `${email} wasn't one.`);
  if (adminEmails().has(email)) console.log(`${email} is still listed in CHAT_ADMIN_EMAILS. Remove it there too.`);
  return 0;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
} finally {
  await closeDb();
}
process.exit(code);
