import { authed } from "@/server/http";
import { deleteAllTaskData } from "@/server/services/accounts";

export const POST = authed(async ({ db, user }) => {
  await deleteAllTaskData(db, user.id);
  return { ok: true };
});
