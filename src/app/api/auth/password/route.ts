import { z } from "zod";
import { authed, demoGuard, readJson } from "@/server/http";
import { changePassword } from "@/server/services/accounts";

export const POST = authed(async ({ db, user, req }) => {
  demoGuard(user, "change passwords");
  const { current, next } = await readJson(req, z.object({ current: z.string().max(200), next: z.string().max(200) }));
  await changePassword(db, user, current, next);
  return { ok: true };
});
