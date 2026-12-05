import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { verifyEmail } from "@/server/services/account-email";

export const POST = publicRoute(async ({ db, req }) => {
  await rateLimit(db, `verify:${clientIp(req.headers)}`, 20, 3600);
  const { token } = await readJson(req, z.object({ token: z.string().min(10).max(200) }));
  await verifyEmail(db, token);
  return { ok: true };
});
