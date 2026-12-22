import { authed, readJson } from "@/server/http";
import { getStaffRoom, roomUpdateSchema, updateRoom } from "@/server/community/admin";

export const GET = authed<{ id: string }>(async ({ db, user }, { id }) => getStaffRoom(db, user, id));

export const PATCH = authed<{ id: string }>(async ({ db, user, req }, { id }) => updateRoom(db, user, id, await readJson(req, roomUpdateSchema, 8 * 1024)));
