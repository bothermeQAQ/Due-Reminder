import { authed } from "@/server/http";
import { chatDirectory } from "@/server/community/rooms";

export const GET = authed(async ({ db, user, req }) => chatDirectory(db, user, req.nextUrl.searchParams.get("q") ?? ""));
