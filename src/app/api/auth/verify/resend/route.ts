import { authed, demoGuard } from "@/server/http";
import { ApiError } from "@/server/errors";
import { rateLimit } from "@/server/security/rate-limit";
import { sendVerificationEmail } from "@/server/services/account-email";
import { emailConfigured } from "@/server/notifications/channels";

export const POST = authed(async ({ db, user }) => {
  demoGuard(user, "send email");
  if (user.emailVerifiedAt) return { ok: true, verified: true };
  if (!emailConfigured()) throw new ApiError(503, "Email isn't available on this server.", "email_not_configured");
  await rateLimit(db, `verify-resend:${user.id}`, 3, 3600);
  try {
    await sendVerificationEmail(db, user);
  } catch (e) {
    console.error("[email] verification delivery failed", e instanceof Error ? e.name : "UnknownError");
    throw new ApiError(502, "The email couldn't be sent. Try again later.", "email_failed");
  }
  return { ok: true };
});
