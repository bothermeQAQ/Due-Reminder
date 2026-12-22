import { authed } from "@/server/http";
import { deleteMessage } from "@/server/community/messages";

export const DELETE = authed<{ roomId: string; messageId: string }>(async ({ db, user }, { roomId, messageId }) => deleteMessage(db, user, roomId, messageId));
