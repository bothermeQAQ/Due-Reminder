import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { mergeCourses } from "@/server/services/settings";

export const POST = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  const { into } = await readJson(req, z.object({ into: z.string().uuid() }));
  await mergeCourses(db, user.id, id, into);
  return { ok: true };
});
