import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { addWebSource } from "@/server/services/integrations";
import { rateLimit } from "@/server/security/rate-limit";

export const POST = authed(async ({ db, user, req }) => {
  await rateLimit(db, `web:${user.id}`, 30, 3600);
  const { url, courseCode, courseName, sheet } = await readJson(req, z.object({ url: z.string().trim().max(2000), courseCode: z.string().max(40).nullish(), courseName: z.string().max(200).nullish(), sheet: z.boolean().optional() }));
  return addWebSource(db, user, url, courseCode || courseName ? { code: courseCode ?? null, name: courseName ?? null } : undefined, { sheet });
});
