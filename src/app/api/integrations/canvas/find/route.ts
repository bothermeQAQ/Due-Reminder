import { eq } from "drizzle-orm";
import { authed } from "@/server/http";
import { findCanvasSchools } from "@/server/adapters/canvas-directory";
import { schoolById } from "@/server/core/schools";
import { userSettings } from "@/server/db/schema";
import { rateLimit } from "@/server/security/rate-limit";

/**
 * GET /api/integrations/canvas/find?q=… — Canvas addresses for a school name. Without q, searches
 * for the school saved in Settings.
 */
export const GET = authed(async ({ db, user, req }) => {
  await rateLimit(db, `canvas-find:${user.id}`, 60, 3600);
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const [s] = await db.select({ schoolId: userSettings.schoolId }).from(userSettings).where(eq(userSettings.userId, user.id));
  const school = schoolById(s?.schoolId);
  return { results: await findCanvasSchools(q, school) };
});
