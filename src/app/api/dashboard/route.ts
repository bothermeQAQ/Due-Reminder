import { authed } from "@/server/http";
import { getDashboard } from "@/server/services/dashboard";

export const GET = authed(async ({ db, user, req }) => getDashboard(db, user, req.nextUrl.searchParams.get("windows") === "1"));
