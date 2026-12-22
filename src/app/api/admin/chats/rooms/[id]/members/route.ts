import { authed } from "@/server/http";
import { staffMembers } from "@/server/community/review";

export const GET = authed<{ id: string }>(async ({ db, user }, { id }) => ({ members: await staffMembers(db, user, id) }));
