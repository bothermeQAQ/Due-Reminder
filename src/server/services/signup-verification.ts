import { randomInt } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { signupCodes } from "../db/schema";
import { validatePasswordStrength } from "../auth/password";
import { ApiError } from "../errors";
import { emailConfigured, sendEmail } from "../notifications/channels";
import { sha256, signupCodeDigest } from "../security/crypto";
import { rateLimit } from "../security/rate-limit";
import { signup, signupSchema } from "./accounts";

export const registrationSchema = signupSchema.extend({
  supportsEmailCode: z.boolean().optional(),
  code: z.string().regex(/^\d{6}$/).optional(),
});

export async function register(db: DB, input: z.infer<typeof registrationSchema>) {
  if (process.env.REQUIRE_SIGNUP_EMAIL_CODE !== "true") return signup(db, input);
  if (!input.supportsEmailCode) throw new ApiError(400, "Update Due Reminder or sign up on the website to verify your email.");
  const weak = validatePasswordStrength(input.password);
  if (weak) throw new ApiError(400, weak);
  if (input.email.endsWith("@demo.local")) throw new ApiError(400, "This email domain is reserved.");
  const emailKey = sha256(input.email);
  if (!input.code) {
    if (!emailConfigured()) throw new ApiError(503, "We can’t send a verification code right now. Try again later.");
    await rateLimit(db, `signup-send-minute:${emailKey}`, 1, 60);
    await rateLimit(db, `signup-send-hour:${emailKey}`, 5, 3600);
    const code = randomInt(1_000_000).toString().padStart(6, "0");
    const digest = signupCodeDigest(input.email, code);
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    try {
      await sendEmail(input.email, "Verify your Due Reminder email", `Your verification code is ${code}. It expires in 10 minutes.`, "/signup", {
        button: "Create account", footer: "If you didn’t request this code, you can ignore this email.",
      });
    } catch {
      throw new ApiError(503, "We couldn’t send your code. Try again in a minute.");
    }
    // A failed or slower resend must not retire the last delivered code.
    await db.insert(signupCodes).values({ emailKey, digest, expiresAt }).onConflictDoUpdate({
      target: signupCodes.emailKey, set: { digest, expiresAt }, setWhere: lt(signupCodes.expiresAt, expiresAt),
    });
    return null;
  }
  await rateLimit(db, `signup-verify:${emailKey}`, 8, 600);
  const digest = signupCodeDigest(input.email, input.code);
  return db.transaction(async (tx) => {
    const now = new Date();
    const used = await tx.delete(signupCodes).where(and(eq(signupCodes.emailKey, emailKey), eq(signupCodes.digest, digest), gt(signupCodes.expiresAt, now))).returning({ key: signupCodes.emailKey });
    if (!used.length) throw new ApiError(400, "That code is incorrect or has expired.");
    return signup(tx as unknown as DB, input, now);
  });
}
