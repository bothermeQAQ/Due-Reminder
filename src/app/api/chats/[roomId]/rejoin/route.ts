import { authed } from "@/server/http";
import { rejoinRoom } from "@/server/community/rooms";

export const POST = authed<{ roomId: string }>(async ({ db, user }, { roomId }) => rejoinRoom(db, user, roomId));
