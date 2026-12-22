import { authed, readJson } from "@/server/http";
import { createInstitution, institutionSchema, listInstitutions } from "@/server/community/admin";

export const GET = authed(async ({ db, user }) => ({ schools: await listInstitutions(db, user) }));

export const POST = authed(async ({ db, user, req }) => createInstitution(db, user, await readJson(req, institutionSchema, 8 * 1024)));
