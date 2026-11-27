import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { markRead } from "@/server/notifications/queue";

export const POST = authed(async ({ db, user, req }) => {
  const { id } = await readJson(req, z.object({ id: z.union([z.literal("all"), z.string().uuid()]) }));
  await markRead(db, user.id, id);
  return { ok: true };
});
