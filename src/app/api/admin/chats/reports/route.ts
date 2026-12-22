import { authed } from "@/server/http";
import { listReports } from "@/server/community/review";

export const GET = authed(async ({ db, user, req }) => {
  const sp = req.nextUrl.searchParams;
  return { reports: await listReports(db, user, { status: sp.get("status") ?? undefined, roomId: sp.get("roomId") ?? undefined }) };
});
