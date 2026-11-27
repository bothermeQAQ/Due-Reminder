import { publicRoute } from "@/server/http";
import { createDemoUser } from "@/server/services/demo";
import { createSession, setSessionCookie } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

/** Start an isolated, temporary demo sandbox (no personal accounts needed). */
export const POST = publicRoute(async ({ db, req }) => {
  await rateLimit(db, `demo:${clientIp(req.headers)}`, Number(process.env.DEMO_RATE_LIMIT_PER_HOUR ?? 20), 3600);
  const user = await createDemoUser(db);
  const s = await createSession(db, user.id, req.headers.get("user-agent"));
  await setSessionCookie(s.token, s.expiresAt < user.demoExpiresAt! ? s.expiresAt : user.demoExpiresAt!);
  return { ok: true };
});
