import { authed, readJson } from "@/server/http";
import { createManualTask, listTasks, taskFilterSchema, taskInputSchema } from "@/server/services/tasks";

export const GET = authed(async ({ db, user, req }) => {
  const sp = Object.fromEntries(req.nextUrl.searchParams);
  return listTasks(db, user.id, taskFilterSchema.parse(sp));
});

export const POST = authed(async ({ db, user, req }) => {
  const input = await readJson(req, taskInputSchema);
  return { id: await createManualTask(db, user.id, input, user.timezone, user.isDemo) };
});
