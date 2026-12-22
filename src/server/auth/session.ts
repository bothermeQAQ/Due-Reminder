/**
 * Cookie sessions. The cookie holds a random 32-byte token; the database stores only its SHA-256.
 * Sessions slide (renewed when < 15 days remain), expire after 30 days, and are httpOnly,
 * SameSite=Lax and Secure in production.
 */
import { and, eq, gt, lt } from "drizzle-orm";
import { cookies } from "next/headers";
import type { DB } from "../db/client";
import { sessions, users, type User } from "../db/schema";
import { randomToken, sha256 } from "../security/crypto";

export const SESSION_COOKIE = "dr_session";
const THIRTY_DAYS = 30 * 24 * 3600 * 1000;

export async function createSession(db: DB, userId: string, userAgent?: string | null): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + THIRTY_DAYS);
  await db.insert(sessions).values({ id: sha256(token), userId, expiresAt, userAgent: userAgent?.slice(0, 200) ?? null });
  return { token, expiresAt };
}

export async function setSessionCookie(token: string, expiresAt: Date) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && (process.env.APP_URL ?? "").startsWith("https://"),
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

export async function userFromToken(db: DB, token: string | undefined | null): Promise<User | null> {
  if (!token || token.length > 100) return null;
  const id = sha256(token);
  const rows = await db
    .select({ user: users, expiresAt: sessions.expiresAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())));
  const row = rows[0];
  if (!row) return null;
  if (row.user.isDemo && row.user.demoExpiresAt && row.user.demoExpiresAt < new Date()) return null;
  if (row.expiresAt.getTime() - Date.now() < THIRTY_DAYS / 2) {
    await db.update(sessions).set({ expiresAt: new Date(Date.now() + THIRTY_DAYS) }).where(eq(sessions.id, id));
  }
  return row.user;
}

export async function currentUser(db: DB): Promise<User | null> {
  const jar = await cookies();
  return userFromToken(db, jar.get(SESSION_COOKIE)?.value);
}

export async function destroySession(db: DB, token: string | undefined) {
  if (!token) return;
  const [session] = await db.delete(sessions).where(eq(sessions.id, sha256(token))).returning({ userId: sessions.userId });
  return session?.userId;
}

export async function purgeExpiredSessions(db: DB) {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
