import { authed, readJson } from "@/server/http";
import { getSettings, settingsPatchSchema, updateSettings } from "@/server/services/settings";

export const GET = authed(async ({ db, user }) => getSettings(db, user));
export const PATCH = authed(async ({ db, user, req }) => {
  await updateSettings(db, user, await readJson(req, settingsPatchSchema));
  const { getDb } = await import("@/server/db/client");
  const { users } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const [fresh] = await getDb().select().from(users).where(eq(users.id, user.id));
  return getSettings(db, fresh);
});
