import { z } from "zod";
import { authed, demoGuard, readJson } from "@/server/http";
import { connectCanvasToken } from "@/server/services/integrations";
import { rateLimit } from "@/server/security/rate-limit";

export const POST = authed(async ({ db, user, req }) => {
  demoGuard(user, "connect a real Canvas account");
  await rateLimit(db, `connect:${user.id}`, 20, 3600);
  const { baseUrl, token } = await readJson(req, z.object({ baseUrl: z.string().trim().min(4).max(300), token: z.string().trim().min(10).max(500) }));
  return connectCanvasToken(db, user, baseUrl, token);
});
