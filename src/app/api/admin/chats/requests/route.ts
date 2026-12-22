import { authed } from "@/server/http";
import { listRequests } from "@/server/community/review";

export const GET = authed(async ({ db, user, req }) => {
  const sp = req.nextUrl.searchParams;
  return { requests: await listRequests(db, user, { status: sp.get("status") ?? undefined, roomId: sp.get("roomId") ?? undefined }) };
});
