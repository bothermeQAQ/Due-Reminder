import { authed } from "@/server/http";
import { deleteAccount } from "@/server/services/accounts";
import { clearSessionCookie } from "@/server/auth/session";

export const DELETE = authed(async ({ db, user }) => {
  await deleteAccount(db, user.id);
  await clearSessionCookie();
  return { ok: true };
});
