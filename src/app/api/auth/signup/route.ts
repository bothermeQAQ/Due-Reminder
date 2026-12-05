import { after } from "next/server";
import { publicRoute, readJson } from "@/server/http";
import { signup, signupSchema } from "@/server/services/accounts";
import { createSession, setSessionCookie } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { trySendVerificationEmail } from "@/server/services/account-email";

export const POST = publicRoute(async ({ db, req }) => {
  await rateLimit(db, `signup:${clientIp(req.headers)}`, 10, 3600);
  const input = await readJson(req, signupSchema);
  const user = await signup(db, input);
  const s = await createSession(db, user.id, req.headers.get("user-agent"));
  await setSessionCookie(s.token, s.expiresAt);
  // Sent after the response: a slow email provider never delays sign-up.
  after(() => trySendVerificationEmail(db, user));
  return { ok: true, user: { id: user.id, email: user.email } };
});
