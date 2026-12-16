import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { sha256 } from "@/server/security/crypto";
import { login } from "@/server/services/accounts";
import { createSession, setSessionCookie } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

const schema = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) });

export const POST = publicRoute(async ({ db, req }) => {
  const { email, password } = await readJson(req, schema);
  await rateLimit(db, `login:${clientIp(req.headers)}`, 20, 600);
  await rateLimit(db, `login-email:${sha256(email)}`, 10, 600);
  const user = await login(db, email, password);
  const s = await createSession(db, user.id, req.headers.get("user-agent"));
  await setSessionCookie(s.token, s.expiresAt);
  return { ok: true };
});
