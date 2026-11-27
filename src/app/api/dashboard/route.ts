import { authed } from "@/server/http";
import { getDashboard } from "@/server/services/dashboard";

export const GET = authed(async ({ db, user }) => getDashboard(db, user));
