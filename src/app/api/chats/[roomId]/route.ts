import { authed } from "@/server/http";
import { getRoom } from "@/server/community/rooms";

export const GET = authed<{ roomId: string }>(async ({ db, user }, { roomId }) => getRoom(db, user, roomId));
