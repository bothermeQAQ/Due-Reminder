import { authed } from "@/server/http";
import { roomMembers } from "@/server/community/safety";

export const GET = authed<{ roomId: string }>(async ({ db, user }, { roomId }) => roomMembers(db, user, roomId));
