import { z } from "zod";
import { authed, demoGuard, readJson } from "@/server/http";
import { rotateCalendarToken } from "@/server/services/settings";

/** Turn the subscription URL on (or issue a new one, revoking the old) / off. */
export const POST = authed(async ({ db, user, req }) => {
  const { enabled } = await readJson(req, z.object({ enabled: z.boolean() }));
  if (enabled) demoGuard(user, "publish a calendar feed");
  const token = await rotateCalendarToken(db, user.id, enabled);
  return { path: token ? `/api/calendar/${token}` : null };
});
