/**
 * Account email: verification links and security notices.
 *
 * Verification is never required to use an account (1.0 accounts keep working unverified); it is what
 * lets the student link Google or Apple to an account whose email differs from theirs, and it is
 * recorded when a reset link or a provider proves the inbox instead. Links carry a random 32-byte
 * token, the database keeps its SHA-256, and a link works once within 24 hours. Sending never blocks
 * the action that triggered it: a failed delivery is logged without the address.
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
  // One live link at a time.
  await db.delete(emailVerifications).where(eq(emailVerifications.userId, user.id));
  const token = randomToken(32);
  await db.insert(emailVerifications).values({ id: sha256(token), userId: user.id, email: user.email, expiresAt: new Date(now.getTime() + DAY) });
  await sendEmail(user.email, "Verify your email", "Confirm this address for your Due Reminder account. The link works once and expires in 24 hours.", `/verify?token=${token}`, {
    button: "Verify email",
    footer: "You receive this because this address was used for a Due Reminder account. If that wasn't you, ignore this email.",
  });
  return process.env.NODE_ENV === "test" ? { sent: true, token } : { sent: true };
}

/** Best-effort variant for flows that must not fail because email did (sign-up). */
export async function trySendVerificationEmail(db: DB, user: User): Promise<void> {
  try {
    await sendVerificationEmail(db, user);
  } catch (e) {
    console.error("[email] verification delivery failed", e instanceof Error ? e.name : "UnknownError");
  }
}

export async function verifyEmail(db: DB, token: string, now = new Date()): Promise<{ userId: string }> {
  const id = sha256(token);
  const [row] = await db.select().from(emailVerifications).where(and(eq(emailVerifications.id, id), isNull(emailVerifications.usedAt), gt(emailVerifications.expiresAt, now)));
  if (!row) throw new ApiError(400, "This link is invalid or has expired.", "invalid_token");
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    const used = await tx
      .update(emailVerifications)
      .set({ usedAt: now })
      .where(and(eq(emailVerifications.id, id), isNull(emailVerifications.usedAt)))
      .returning({ id: emailVerifications.id });
    if (!used.length) throw new ApiError(400, "This link was already used.", "invalid_token");
    const [u] = await tx.select().from(users).where(eq(users.id, row.userId));
    // A link proves the inbox it was sent to, not whatever address the account has now.
    if (!u || u.email.toLowerCase() !== row.email.toLowerCase()) throw new ApiError(400, "This link is invalid or has expired.", "invalid_token");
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
