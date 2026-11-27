import { z } from "zod";
import { authed, demoGuard, readJson } from "@/server/http";
import { connectCanvasIcs } from "@/server/services/integrations";
import { rateLimit } from "@/server/security/rate-limit";

export const POST = authed(async ({ db, user, req }) => {
  demoGuard(user, "connect a real Canvas account");
  await rateLimit(db, `connect:${user.id}`, 20, 3600);
  const { url, label } = await readJson(req, z.object({ url: z.string().trim().min(10).max(2000), label: z.string().max(100).optional() }));
  return connectCanvasIcs(db, user, url, label);
});
