import { authed, readJson } from "@/server/http";
import { resolveReport, resolveSchema } from "@/server/community/review";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => resolveReport(db, user, id, await readJson(req, resolveSchema, 4 * 1024)));
