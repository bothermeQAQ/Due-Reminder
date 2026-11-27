import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { resolveConflict } from "@/server/services/tasks";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  const { accept } = await readJson(req, z.object({ accept: z.boolean() }));
  await resolveConflict(db, user.id, id, accept);
  return { ok: true };
});
