import { authed, readJson } from "@/server/http";
import { decideRequest, decisionSchema } from "@/server/community/review";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => decideRequest(db, user, id, await readJson(req, decisionSchema, 4 * 1024)));
