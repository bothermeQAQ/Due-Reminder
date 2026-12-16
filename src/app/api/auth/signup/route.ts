import { publicRoute, readJson } from "@/server/http";
import { register, registrationSchema } from "@/server/services/signup-verification";
import { createSession, setSessionCookie } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

export const POST = publicRoute(async ({ db, req }) => {
  const input = await readJson(req, registrationSchema);
  // A valid signup uses both steps. A shared campus IP must not spend its send budget on verification.
  await rateLimit(db, `signup-${input.code ? "verify" : "send"}:${clientIp(req.headers)}`, input.code ? 80 : 30, 3600);
  const user = await register(db, input);
  if (!user) return { verificationRequired: true };
  const s = await createSession(db, user.id, req.headers.get("user-agent"));
  await setSessionCookie(s.token, s.expiresAt);
  return { ok: true, user: { id: user.id, email: user.email } };
});
