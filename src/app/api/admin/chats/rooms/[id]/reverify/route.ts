import { authed } from "@/server/http";
import { requestReverification } from "@/server/community/admin";

export const POST = authed<{ id: string }>(async ({ db, user }, { id }) => requestReverification(db, user, id));
