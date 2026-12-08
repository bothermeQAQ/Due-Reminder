import { z } from "zod";
import { authed, demoGuard } from "@/server/http";
import { unlinkIdentity } from "@/server/services/sign-in";

export const DELETE = authed<{ provider: string }>(async ({ db, user }, params) => {
  demoGuard(user, "change sign-in methods");
  const provider = z.enum(["google", "apple"]).parse(params.provider);
  await unlinkIdentity(db, user, provider);
  return { ok: true };
});
