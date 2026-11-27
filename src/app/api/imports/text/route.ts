import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { importText } from "@/server/services/uploads";
import { rateLimit } from "@/server/security/rate-limit";

const schema = z.object({
  kind: z.enum(["email", "syllabus", "gradescope"]),
  text: z.string().max(300_000),
  courseCode: z.string().max(40).nullish(),
  courseName: z.string().max(200).nullish(),
  referenceDate: z.string().max(40).nullish(),
  termId: z.string().uuid().nullish(),
});

export const POST = authed(async ({ db, user, req }) => {
  await rateLimit(db, `upload:${user.id}`, 60, 3600);
  return importText(db, user, await readJson(req, schema, 400_000));
});
