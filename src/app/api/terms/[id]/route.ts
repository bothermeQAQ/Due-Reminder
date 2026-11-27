import { authed } from "@/server/http";
import { deleteTerm } from "@/server/services/settings";

export const DELETE = authed<{ id: string }>(async ({ db, user }, { id }) => {
  await deleteTerm(db, user.id, id);
  return { ok: true };
});
