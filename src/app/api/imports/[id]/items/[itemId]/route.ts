import { authed, readJson } from "@/server/http";
import { itemPatchSchema, updateItem } from "@/server/services/imports";

export const PATCH = authed<{ id: string; itemId: string }>(async ({ db, user, req }, { id, itemId }) => {
  await updateItem(db, user.id, id, itemId, await readJson(req, itemPatchSchema));
  return { ok: true };
});
