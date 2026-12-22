import { authed } from "@/server/http";
import { leaveRoom } from "@/server/community/rooms";

export const POST = authed<{ roomId: string }>(async ({ db, user }, { roomId }) => leaveRoom(db, user, roomId));
