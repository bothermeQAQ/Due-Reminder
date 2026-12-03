/**
 * Password reset by email (audit E2). The emailed link carries a random 32-byte token; the database
 * stores only its SHA-256. Tokens expire after one hour, are single-use, and a successful reset signs
 * out every session. The request endpoint answers the same way whether or not the email exists.
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { passwordResets, sessions, users } from "../db/schema";
import { ApiError } from "../errors";
import { hashPassword, validatePasswordStrength } from "../auth/password";
import { randomToken, sha256 } from "../security/crypto";
import { emailConfigured, sendEmail } from "../notifications/channels";

const ONE_HOUR = 3600 * 1000;

export function resetAvailable(): boolean {
  return emailConfigured();
}

/** Who people write to for help (the support and privacy contact), if the server names one. */
export function supportContact(): string | undefined {
  return process.env.PRIVACY_CONTACT?.trim() || undefined;
}

export async function requestPasswordReset(db: DB, email: string, now = new Date()): Promise<{ token?: string }> {
  if (!emailConfigured()) {
    const contact = supportContact();
    throw new ApiError(
      503,
      contact
        ? `Password reset by email isn't available yet. Email ${contact} from the address you signed up with, and we'll help you back in.`
        : "Password reset by email isn't set up on this server. Ask the person who runs it to configure SMTP.",
      "email_not_configured",
    );
  }
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`);
  if (!u || u.isDemo) return {};
  // One live link at a time.
  await db.delete(passwordResets).where(eq(passwordResets.userId, u.id));
  const token = randomToken(32);
  await db.insert(passwordResets).values({ id: sha256(token), userId: u.id, expiresAt: new Date(now.getTime() + ONE_HOUR) });
  await sendEmail(
    u.email,
    "Reset your Due Reminder password",
    "Someone (hopefully you) asked to reset the password for this Due Reminder account.\nThe link below works once and expires in one hour. If you didn't ask for this, you can ignore this email.",
    `/reset?token=${token}`,
    { button: "Choose a new password", footer: "You receive this because a password reset was requested for your account." },
  );
  return process.env.NODE_ENV === "test" ? { token } : {};
}

export async function resetPassword(db: DB, token: string, password: string, now = new Date()): Promise<{ userId: string }> {
  const id = sha256(token);
  const [r] = await db
    .select()
    .from(passwordResets)
    .where(and(eq(passwordResets.id, id), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, now)));
  if (!r) throw new ApiError(400, "This reset link is invalid or has expired. Ask for a new one.", "invalid_token");
  const weak = validatePasswordStrength(password);
  if (weak) throw new ApiError(400, weak);
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    // Single use: only the first concurrent request flips usedAt.
    const used = await tx
      .update(passwordResets)
      .set({ usedAt: now })
      .where(and(eq(passwordResets.id, id), isNull(passwordResets.usedAt)))
      .returning({ id: passwordResets.id });
    if (!used.length) throw new ApiError(400, "This reset link was already used.", "invalid_token");
    await tx.update(users).set({ passwordHash: await hashPassword(password), updatedAt: now }).where(eq(users.id, r.userId));
    await tx.delete(sessions).where(eq(sessions.userId, r.userId));
  });
  return { userId: r.userId };
}
