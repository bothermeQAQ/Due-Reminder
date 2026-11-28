import { authed, readJson } from "@/server/http";
import { getSettings, settingsPatchSchema, updateSettings } from "@/server/services/settings";

export const GET = authed(async ({ db, user }) => getSettings(db, user));
export const PATCH = authed(async ({ db, user, req }) => {
  await updateSettings(db, user, await readJson(req, settingsPatchSchema));
  // Re-read the user: name / timezone may have changed.
  return getSettings(db, user.id);
});
