import { authed, readJson } from "@/server/http";
import { deleteTask, getTaskDetail, taskPatchSchema, updateTask } from "@/server/services/tasks";

export const GET = authed<{ id: string }>(async ({ db, user }, { id }) => getTaskDetail(db, user.id, id));

export const PATCH = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  await updateTask(db, user.id, id, await readJson(req, taskPatchSchema));
  return getTaskDetail(db, user.id, id);
});

export const DELETE = authed<{ id: string }>(async ({ db, user }, { id }) => {
  await deleteTask(db, user.id, id);
  return { ok: true };
});
