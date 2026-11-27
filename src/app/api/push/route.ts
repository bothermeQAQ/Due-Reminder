import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { deletePushSubscription, pushSubSchema, savePushSubscription } from "@/server/services/notifications";

export const POST = authed(async ({ db, user, req }) => {
  await savePushSubscription(db, user, await readJson(req, pushSubSchema), req.headers.get("user-agent"));
  return { ok: true };
});

export const DELETE = authed(async ({ db, user, req }) => {
  const { endpoint } = await readJson(req, z.object({ endpoint: z.string().max(2000) }));
  await deletePushSubscription(db, user.id, endpoint);
  return { ok: true };
});
