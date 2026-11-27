import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { setAllDecisions } from "@/server/services/imports";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  const { decision } = await readJson(req, z.object({ decision: z.enum(["accepted", "rejected"]) }));
  await setAllDecisions(db, user.id, id, decision);
  return { ok: true };
});
