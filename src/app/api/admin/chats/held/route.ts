import { authed } from "@/server/http";
import { listHeld } from "@/server/community/review";

export const GET = authed(async ({ db, user, req }) => ({ messages: await listHeld(db, user, { roomId: req.nextUrl.searchParams.get("roomId") ?? undefined }) }));
