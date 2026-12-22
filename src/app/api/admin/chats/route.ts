import { authed } from "@/server/http";
import { staffOverview } from "@/server/community/review";

export const GET = authed(async ({ db, user }) => staffOverview(db, user));
