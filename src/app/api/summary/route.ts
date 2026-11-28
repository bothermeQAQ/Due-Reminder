import { authed } from "@/server/http";
import { getSummary } from "@/server/services/summary";

export const GET = authed(async ({ db, user }) => getSummary(db, user));
