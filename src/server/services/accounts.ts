/** Sign-up, sign-in, account deletion and data export. */
import { and, eq, getTableColumns, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import * as s from "../db/schema";
import { ApiError } from "../errors";
import { hashPassword, validatePasswordStrength, verifyPassword } from "../auth/password";
import { decryptJson } from "../security/crypto";
import { IANAZone } from "luxon";
import { revokeGoogleToken, type GmailTokens } from "../adapters/gmail";
import { notifySecurityEvent } from "./account-email";
import { revokeAllIdentities } from "./sign-in";
import { revokeCanvasGrants } from "./integrations";

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(200),
  name: z.string().trim().max(100).optional(),
  timezone: z.string().max(64).optional(),
});

export async function signup(db: DB, input: z.infer<typeof signupSchema>): Promise<s.User> {
  const weak = validatePasswordStrength(input.password);
  if (weak) throw new ApiError(400, weak);
  if (input.email.endsWith("@demo.local")) throw new ApiError(400, "This email domain is reserved.");
  // Hash while the database checks the email: the hash is most of a sign-up's time.
  const [existing, passwordHash] = await Promise.all([db.select({ id: s.users.id }).from(s.users).where(sql`lower(${s.users.email}) = ${input.email}`), hashPassword(input.password)]);
  if (existing.length) throw new ApiError(409, "An account with this email already exists.");
  const [u] = await db
    .insert(s.users)
    // The browser's own zone; UTC only if it sent none we recognise. Setup shows it so it can be changed.
    .values({ email: input.email, name: input.name ?? null, passwordHash, timezone: input.timezone && IANAZone.isValidZone(input.timezone) ? input.timezone : "UTC" })
    .returning();
  // No school, term or calendar is assumed: the student names their school and term dates in setup.
  await db.insert(s.userSettings).values({ userId: u.id });
  return u;
}

export async function login(db: DB, email: string, password: string): Promise<s.User> {
  const [u] = await db.select().from(s.users).where(sql`lower(${s.users.email}) = ${email.trim().toLowerCase()}`);
  // Always run a hash comparison to keep timing similar for unknown emails.
  const ok = await verifyPassword(password, u?.passwordHash ?? "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA");
  if (!u || !ok) throw new ApiError(401, "Incorrect email or password.");
  if (u.isDemo && u.demoExpiresAt && u.demoExpiresAt < new Date()) throw new ApiError(401, "This demo session has expired.");
  return u;
}

export async function changePassword(db: DB, user: s.User, current: string, next: string) {
  if (!(await verifyPassword(current, user.passwordHash))) throw new ApiError(400, "Current password is incorrect.");
  const weak = validatePasswordStrength(next);
  if (weak) throw new ApiError(400, weak);
  await db.update(s.users).set({ passwordHash: await hashPassword(next) }).where(eq(s.users.id, user.id));
  await db.delete(s.sessions).where(eq(s.sessions.userId, user.id));
  await notifySecurityEvent(user, { kind: "password_changed" });
}

/** Delete the account and everything it owns (cascades), revoking Google, Canvas and Apple grants first. */
export async function deleteAccount(db: DB, userId: string) {
  const gm = await db.select().from(s.integrations).where(and(eq(s.integrations.userId, userId), eq(s.integrations.kind, "gmail")));
  for (const g of gm) {
    const t = decryptJson<GmailTokens>(g.secretEnc);
    if (t) await revokeGoogleToken(t.refreshToken ?? t.accessToken);
  }
  await revokeCanvasGrants(db, userId);
  await revokeAllIdentities(db, userId);
  await db.delete(s.users).where(eq(s.users.id, userId));
}

/** Delete all task data but keep the account and settings. */
export async function deleteAllTaskData(db: DB, userId: string) {
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    // Connections stay, but start over: Gmail re-reads its look-back window (its "read up to" point and
    // read list are gone), and websites go through review again (the old review decisions are gone).
    // This runs first and takes each connection's row lock: a sync writing right now finishes before
    // the deletion (so its tasks are deleted too), and one still fetching loses its lease and writes
    // nothing, instead of bringing back tasks or its old "read up to" point afterwards.
    const conns = await tx.select().from(s.integrations).where(eq(s.integrations.userId, userId)).for("update");
    const [settings] = await tx.select({ interval: s.userSettings.syncIntervalMinutes }).from(s.userSettings).where(eq(s.userSettings.userId, userId));
    // "Sync manually" (interval 0) stays manual: the next Sync the student presses starts over.
    const automatic = (settings?.interval ?? 60) > 0;
    for (const c of conns) {
      await tx
        .update(s.integrations)
        .set({
          cursor: {},
          config: c.kind === "web" ? { ...c.config, reviewed: false } : c.config,
          status: c.status === "syncing" ? (c.lastSyncStatus === "error" ? "error" : "connected") : c.status,
          lockedUntil: null,
          nextSyncAt: c.autoSync && automatic ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(s.integrations.id, c.id));
    }
    await tx.delete(s.tasks).where(eq(s.tasks.userId, userId));
    await tx.delete(s.courses).where(eq(s.courses.userId, userId));
    await tx.delete(s.courseMerges).where(eq(s.courseMerges.userId, userId));
    await tx.delete(s.importBatches).where(eq(s.importBatches.userId, userId));
    await tx.delete(s.notifications).where(eq(s.notifications.userId, userId));
    await tx.delete(s.processedMessages).where(eq(s.processedMessages.userId, userId));
  });
}

/** Everything we store about the user, minus secrets. */
export async function exportData(db: DB, userId: string) {
  const [u] = await db.select().from(s.users).where(eq(s.users.id, userId));
  const by = (col: Parameters<typeof eq>[0]) => eq(col, userId);
  const { calendarToken, ...settingsColumns } = getTableColumns(s.userSettings);
  void calendarToken;
  return {
    exportedAt: new Date().toISOString(),
    user: { id: u.id, email: u.email, emailVerifiedAt: u.emailVerifiedAt, name: u.name, timezone: u.timezone, createdAt: u.createdAt },
    signInMethods: await db
      .select({ provider: s.userIdentities.provider, email: s.userIdentities.email, isPrivateEmail: s.userIdentities.isPrivateEmail, createdAt: s.userIdentities.createdAt, lastUsedAt: s.userIdentities.lastUsedAt })
      .from(s.userIdentities)
      .where(by(s.userIdentities.userId)),
    settings: await db.select(settingsColumns).from(s.userSettings).where(by(s.userSettings.userId)),
    terms: await db.select().from(s.terms).where(by(s.terms.userId)),
    courses: await db.select().from(s.courses).where(by(s.courses.userId)),
    courseMerges: await db.select().from(s.courseMerges).where(by(s.courseMerges.userId)),
    tasks: await db.select().from(s.tasks).where(by(s.tasks.userId)),
    taskSources: await db.select().from(s.taskSources).where(by(s.taskSources.userId)),
    taskChanges: await db.select().from(s.taskChanges).where(by(s.taskChanges.userId)),
    taskConflicts: await db.select().from(s.taskConflicts).where(by(s.taskConflicts.userId)),
    integrations: (await db.select().from(s.integrations).where(eq(s.integrations.userId, userId))).map(({ secretEnc: _secret, ...rest }) => {
      void _secret;
      return rest;
    }),
    imports: await db.select().from(s.importBatches).where(by(s.importBatches.userId)),
    reviewItems: await db.select().from(s.importItems).where(by(s.importItems.userId)),
    privateExtractions: await db.select().from(s.extractionRuns).where(by(s.extractionRuns.userId)),
    syncHistory: await db.select().from(s.syncRuns).where(by(s.syncRuns.userId)),
    deliveries: await db.select().from(s.notificationDeliveries).where(by(s.notificationDeliveries.userId)),
    processedEmails: await db.select().from(s.processedMessages).where(by(s.processedMessages.userId)),
    notifications: await db.select().from(s.notifications).where(by(s.notifications.userId)),
  };
}

export async function purgeExpiredDemos(db: DB) {
  const r = await db.delete(s.users).where(and(eq(s.users.isDemo, true), lt(s.users.demoExpiresAt, new Date()))).returning({ id: s.users.id });
  await db.delete(s.oauthStates).where(lt(s.oauthStates.expiresAt, new Date()));
  return r.length;
}
