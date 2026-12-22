import { authed, readJson } from "@/server/http";
import { institutionSchema, updateInstitution } from "@/server/community/admin";

export const PATCH = authed<{ id: string }>(async ({ db, user, req }, { id }) => updateInstitution(db, user, id, await readJson(req, institutionSchema.partial(), 8 * 1024)));
