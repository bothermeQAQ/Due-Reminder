import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { markRead } from "@/server/community/messages";

export const POST = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => {
  const { seq } = await readJson(req, z.object({ seq: z.number().int().min(0) }), 1024);
  return markRead(db, user, roomId, seq);
});
