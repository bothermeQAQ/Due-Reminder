import { authed, readJson } from "@/server/http";
import { courseInputSchema, deleteCourse, updateCourse } from "@/server/services/settings";

export const PATCH = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  await updateCourse(db, user.id, id, await readJson(req, courseInputSchema));
  return { ok: true };
});
export const DELETE = authed<{ id: string }>(async ({ db, user }, { id }) => {
  await deleteCourse(db, user.id, id);
  return { ok: true };
});
