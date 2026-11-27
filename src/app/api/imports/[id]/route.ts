import { authed } from "@/server/http";
import { getBatch } from "@/server/services/imports";

export const GET = authed<{ id: string }>(async ({ db, user }, { id }) => getBatch(db, user.id, id));
