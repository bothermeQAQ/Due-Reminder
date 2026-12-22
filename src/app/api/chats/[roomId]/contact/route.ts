import { authed, readJson } from "@/server/http";
import { contactModerators, contactSchema } from "@/server/community/safety";

export const POST = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => {
  const { note } = await readJson(req, contactSchema, 8 * 1024);
  return contactModerators(db, user, roomId, note);
});
