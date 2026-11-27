import { authed } from "@/server/http";
import { listBatches } from "@/server/services/imports";

export const GET = authed(async ({ db, user, req }) => listBatches(db, user.id, req.nextUrl.searchParams.get("status") ?? undefined));
