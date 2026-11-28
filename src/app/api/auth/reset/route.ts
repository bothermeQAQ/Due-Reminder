import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { resetPassword } from "@/server/services/password-reset";

const schema = z.object({ token: z.string().min(20).max(100), password: z.string().min(1).max(200) });

export const POST = publicRoute(async ({ db, req }) => {
  const { token, password } = await readJson(req, schema);
  await rateLimit(db, `reset:${clientIp(req.headers)}`, 20, 3600);
  await resetPassword(db, token, password);
  return { ok: true };
});
