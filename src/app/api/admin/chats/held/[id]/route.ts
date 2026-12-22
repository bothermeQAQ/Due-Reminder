import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { decideHeld } from "@/server/community/review";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  const { action } = await readJson(req, z.object({ action: z.enum(["release", "remove"]) }), 1024);
  return decideHeld(db, user, id, action);
});
