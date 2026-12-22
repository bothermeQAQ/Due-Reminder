import { authed, readJson } from "@/server/http";
import { roomNotesSchema, updateRoomNotes } from "@/server/community/review";

export const PATCH = authed<{ id: string }>(async ({ db, user, req }, { id }) => updateRoomNotes(db, user, id, await readJson(req, roomNotesSchema, 8 * 1024)));
