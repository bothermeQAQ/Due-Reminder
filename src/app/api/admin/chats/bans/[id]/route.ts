import { authed } from "@/server/http";
import { liftBan } from "@/server/community/admin";

export const DELETE = authed<{ id: string }>(async ({ db, user }, { id }) => liftBan(db, user, id));
