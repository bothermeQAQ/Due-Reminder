import { authed } from "@/server/http";
import { listPendingConflicts } from "@/server/services/tasks";

export const GET = authed(async ({ db, user }) => listPendingConflicts(db, user.id));
