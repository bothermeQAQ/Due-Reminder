import { authed, readJson } from "@/server/http";
import { cancelRequest, requestAccess, requestSchema } from "@/server/community/rooms";

export const POST = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => requestAccess(db, user, roomId, await readJson(req, requestSchema, 8 * 1024)));

export const DELETE = authed<{ roomId: string }>(async ({ db, user }, { roomId }) => cancelRequest(db, user, roomId));
