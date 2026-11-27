import { authed } from "@/server/http";
import { commitBatch } from "@/server/services/imports";

export const POST = authed<{ id: string }>(async ({ db, user }, { id }) => commitBatch(db, user.id, id));
