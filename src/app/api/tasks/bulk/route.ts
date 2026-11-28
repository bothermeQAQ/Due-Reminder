import { authed, readJson } from "@/server/http";
import { bulkSchema, bulkUpdate } from "@/server/services/tasks";

/** Bulk complete / reopen / delete / restore (undo) / move to course / change type. */
export const POST = authed(async ({ db, user, req }) => bulkUpdate(db, user.id, await readJson(req, bulkSchema)));
