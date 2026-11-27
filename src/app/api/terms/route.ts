import { authed, readJson } from "@/server/http";
import { createTerm, listTerms, termInputSchema } from "@/server/services/settings";
import { TERM_PRESETS } from "@/server/core/terms";

export const GET = authed(async ({ db, user }) => ({ terms: await listTerms(db, user.id), presets: TERM_PRESETS }));
export const POST = authed(async ({ db, user, req }) => createTerm(db, user, await readJson(req, termInputSchema)));
