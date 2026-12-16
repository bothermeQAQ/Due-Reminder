/**
 * Account email: verification links and security notices.
 *
 * Existing unverified accounts can verify from Settings. New signups use signup-verification.ts.
 * Links carry a random 32-byte token, the database keeps its SHA-256, and a link works once within
 * 24 hours. Only a successful resend should replace a working link.
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import type { DB } from "../db/client";
import { emailVerifications, users, type User } from "../db/schema";
import { ApiError } from "../errors";
import { randomToken, sha256 } from "../security/crypto";
import { emailConfigured, sendEmail } from "../notifications/channels";

const DAY = 24 * 3600 * 1000;

export async function sendVerificationEmail(db: DB, user: User, now = new Date()): Promise<{ sent: boolean; token?: string }> {
  if (user.isDemo || user.emailVerifiedAt || !emailConfigured()) return { sent: false };
  const token = randomToken(32);
  await sendEmail(user.email, "Verify your email", "Confirm this address for your Due Reminder account. The link works once and expires in 24 hours.", `/verify?token=${token}`, {
    button: "Verify email",
    footer: "You receive this because this address was used for a Due Reminder account. If that wasn't you, ignore this email.",
  });
  // Do not hold the transaction during delivery. Lock the account before changing links here
  // and on redemption, so two resends cannot leave multiple live links or undo a verification.
  const sent = await db.transaction(async (tx) => {
    const [account] = await tx.select({ email: users.email, verified: users.emailVerifiedAt })
      .from(users).where(eq(users.id, user.id)).for("update");
    if (!account || account.verified || account.email !== user.email) return false;
    const [newer] = await tx.select({ id: emailVerifications.id }).from(emailVerifications)
      .where(and(eq(emailVerifications.userId, user.id), gt(emailVerifications.createdAt, now))).limit(1);
    if (newer) return false;
    await tx.delete(emailVerifications).where(eq(emailVerifications.userId, user.id));
    await tx.insert(emailVerifications).values({
      id: sha256(token), userId: user.id, email: user.email, createdAt: now, expiresAt: new Date(now.getTime() + DAY),
    });
    return true;
  });
  return sent && process.env.NODE_ENV === "test" ? { sent, token } : { sent };
}

export async function verifyEmail(db: DB, token: string, now = new Date()): Promise<{ userId: string }> {
  const id = sha256(token);
  const [row] = await db.select().from(emailVerifications).where(and(eq(emailVerifications.id, id), isNull(emailVerifications.usedAt), gt(emailVerifications.expiresAt, now)));
  if (!row) throw new ApiError(400, "This link is invalid or has expired.", "invalid_token");
  await db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, row.userId)).for("update");
    if (!u || u.email.toLowerCase() !== row.email.toLowerCase()) throw new ApiError(400, "This link is invalid or has expired.", "invalid_token");
    const used = await tx
      .update(emailVerifications)
      .set({ usedAt: now })
      .where(and(eq(emailVerifications.id, id), isNull(emailVerifications.usedAt)))
      .returning({ id: emailVerifications.id });
    if (!used.length) throw new ApiError(400, "This link was already used.", "invalid_token");
    if (!u.emailVerifiedAt) await tx.update(users).set({ emailVerifiedAt: now, updatedAt: now }).where(eq(users.id, u.id));
  });
  return { userId: row.userId };
}

export type SecurityEvent = { kind: "password_changed" } | { kind: "method_added"; provider: string } | { kind: "method_removed"; provider: string };

const PROVIDER_NAMES: Record<string, string> = { google: "Google", apple: "Apple" };

/** Tell the student about a change to how their account signs in. Never throws. */
export async function notifySecurityEvent(user: Pick<User, "email" | "isDemo">, event: SecurityEvent): Promise<void> {
  if (user.isDemo || !emailConfigured()) return;
  const provider = "provider" in event ? (PROVIDER_NAMES[event.provider] ?? event.provider) : "";
  const [subject, body] =
    event.kind === "password_changed"
      ? ["Your password was changed", "The password for your Due Reminder account was changed, and every device was signed out."]
      : event.kind === "method_added"
        ? [`Sign in with ${provider} was added`, `Your Due Reminder account can now be opened with ${provider}.`]
        : [`Sign in with ${provider} was removed`, `Your Due Reminder account can no longer be opened with ${provider}.`];
  try {
    await sendEmail(user.email, subject, `${body}\nIf this wasn't you, reset your password now.`, "/forgot", {
      button: "Reset password",
      footer: "You receive this because it concerns how your account signs in.",
    });
  } catch (e) {
    console.error("[email] security notice delivery failed", e instanceof Error ? e.name : "UnknownError");
  }
}
