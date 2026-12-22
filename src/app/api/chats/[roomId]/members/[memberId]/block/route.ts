import { authed } from "@/server/http";
import { blockMember, unblockMember } from "@/server/community/safety";

export const POST = authed<{ roomId: string; memberId: string }>(async ({ db, user }, { roomId, memberId }) => blockMember(db, user, roomId, memberId));

export const DELETE = authed<{ roomId: string; memberId: string }>(async ({ db, user }, { roomId, memberId }) => unblockMember(db, user, roomId, memberId));
