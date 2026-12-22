import { authed, readJson } from "@/server/http";
import { listMessages, sendMessage, sendSchema } from "@/server/community/messages";

export const GET = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => {
  const before = Number(req.nextUrl.searchParams.get("before"));
  return listMessages(db, user, roomId, { before: Number.isInteger(before) && before > 0 ? before : undefined });
});

export const POST = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => sendMessage(db, user, roomId, await readJson(req, sendSchema, 32 * 1024)));
