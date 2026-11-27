import { authed } from "@/server/http";
import { getCatalog } from "@/server/services/catalog";

export const GET = authed(async ({ db, user }) => getCatalog(db, user));
