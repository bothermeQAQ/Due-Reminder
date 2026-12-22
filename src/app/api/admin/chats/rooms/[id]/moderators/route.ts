import { authed, readJson } from "@/server/http";
import { addModerator, moderatorSchema } from "@/server/community/admin";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => addModerator(db, user, id, await readJson(req, moderatorSchema, 4 * 1024)));
