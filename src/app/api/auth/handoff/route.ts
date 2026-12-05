import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { ApiError } from "@/server/errors";
import { createSession, currentUser, setSessionCookie } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { consumeHandoff, linkIdentity, signInWithIdentity } from "@/server/services/sign-in";

/** The iOS app trades the code from a browser sign-in, plus the verifier only it holds, for a session or a link. */
export const POST = publicRoute(async ({ db, req }) => {
  await rateLimit(db, `signin:${clientIp(req.headers)}`, 30, 600);
  const { code, verifier } = await readJson(req, z.object({ code: z.string().min(20).max(200), verifier: z.string().min(43).max(128) }));
  const data = await consumeHandoff(db, code, verifier);
  if (data.mode === "link") {
    const user = await currentUser(db);
    if (!user) throw new ApiError(401, "Please sign in.", "unauthenticated");
    await linkIdentity(db, user, data.identity);
    return { ok: true };
  }
  const { user, created } = await signInWithIdentity(db, data.identity, { timezone: data.timezone });
  const s = await createSession(db, user.id, req.headers.get("user-agent"));
  await setSessionCookie(s.token, s.expiresAt);
  return { ok: true, created, user: { id: user.id, email: user.email } };
});
