import { authed } from "@/server/http";
import { searchMessages } from "@/server/community/messages";

export const GET = authed<{ roomId: string }>(async ({ db, user, req }, { roomId }) => searchMessages(db, user, roomId, req.nextUrl.searchParams.get("q") ?? ""));
