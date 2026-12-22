import { authed } from "@/server/http";
import { chatHome } from "@/server/community/rooms";

export const GET = authed(async ({ db, user }) => chatHome(db, user));
