import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { requestPasswordReset } from "@/server/services/password-reset";

const schema = z.object({ email: z.string().trim().toLowerCase().email().max(200) });

export const POST = publicRoute(async ({ db, req }) => {
  const { email } = await readJson(req, schema);
  await rateLimit(db, `forgot:${clientIp(req.headers)}`, 10, 3600);
  await rateLimit(db, `forgot-email:${email}`, 3, 3600);
  await requestPasswordReset(db, email);
  // Same answer whether or not the account exists.
  return { ok: true };
});
