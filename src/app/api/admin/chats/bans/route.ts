import { authed, readJson } from "@/server/http";
import { banSchema, createBan, listBans } from "@/server/community/admin";

export const GET = authed(async ({ db, user }) => ({ bans: await listBans(db, user) }));

export const POST = authed(async ({ db, user, req }) => createBan(db, user, await readJson(req, banSchema, 4 * 1024)));
