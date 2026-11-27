import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { sendTestNotification } from "@/server/services/notifications";
import { rateLimit } from "@/server/security/rate-limit";

export const POST = authed(async ({ db, user, req }) => {
  await rateLimit(db, `testnotif:${user.id}`, 20, 3600);
  const { channel } = await readJson(req, z.object({ channel: z.enum(["in_app", "email", "push"]) }));
  return sendTestNotification(db, user, channel);
});
