import { authed } from "@/server/http";
import { messageUpdates } from "@/server/community/messages";

export const GET = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => messageUpdates(db, user, roomId, Number(req.nextUrl.searchParams.get("since") ?? "0")));
