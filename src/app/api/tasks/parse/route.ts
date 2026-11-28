import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { parseQuickAdd } from "@/server/core/quick-add";
import { userContext } from "@/server/services/context";
import { listCourses } from "@/server/services/settings";

/** Quick add: understand one typed line (date, course, type) without saving anything. */
export const POST = authed(async ({ db, user, req }) => {
  const { text } = await readJson(req, z.object({ text: z.string().max(300) }));
  const [ctx, courses] = await Promise.all([userContext(db, user), listCourses(db, user.id)]);
  return parseQuickAdd(text, { timezone: user.timezone, term: ctx.term, courses: courses.filter((c) => !c.archived) });
});
