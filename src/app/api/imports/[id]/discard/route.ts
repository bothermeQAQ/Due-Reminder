import { authed } from "@/server/http";
import { discardBatch } from "@/server/services/imports";

export const POST = authed<{ id: string }>(async ({ db, user }, { id }) => {
  await discardBatch(db, user.id, id);
  return { ok: true };
});
