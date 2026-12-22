import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { setRoomMuted } from "@/server/community/rooms";

export const PATCH = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => {
  const { muted } = await readJson(req, z.object({ muted: z.boolean() }), 1024);
  return setRoomMuted(db, user, roomId, muted);
});
