import { authed } from "@/server/http";
import { actionLog } from "@/server/community/admin";

export const GET = authed(async ({ db, user, req }) => ({ actions: await actionLog(db, user, { roomId: req.nextUrl.searchParams.get("roomId") ?? undefined }) }));
