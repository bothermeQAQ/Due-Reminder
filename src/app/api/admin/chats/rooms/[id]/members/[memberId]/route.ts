import { authed, readJson } from "@/server/http";
import { memberActionInput, moderateMember } from "@/server/community/review";

export const POST = authed<{ id: string; memberId: string }>(async ({ db, user, req }, { id, memberId }) => moderateMember(db, user, id, memberId, await readJson(req, memberActionInput, 4 * 1024)));
