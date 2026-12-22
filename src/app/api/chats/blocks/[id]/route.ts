import { authed } from "@/server/http";
import { unblock } from "@/server/community/safety";

export const DELETE = authed<{ id: string }>(async ({ db, user }, { id }) => unblock(db, user, id));
