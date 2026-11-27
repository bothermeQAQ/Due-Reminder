import { authed, readJson } from "@/server/http";
import { courseInputSchema, createCourse, listCourses } from "@/server/services/settings";

export const GET = authed(async ({ db, user }) => listCourses(db, user.id));
export const POST = authed(async ({ db, user, req }) => ({ id: await createCourse(db, user, await readJson(req, courseInputSchema)) }));
