import { authed, readJson } from "@/server/http";
import { reportMessage, reportSchema } from "@/server/community/safety";

export const POST = authed<{ roomId: string; messageId: string }>(async ({ db, user, req }, { roomId, messageId }) => reportMessage(db, user, roomId, messageId, await readJson(req, reportSchema, 8 * 1024)));
