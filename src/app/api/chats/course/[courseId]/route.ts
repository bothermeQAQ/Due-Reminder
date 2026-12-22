import { authed } from "@/server/http";
import { courseChat } from "@/server/community/rooms";

export const GET = authed<{ courseId: string }>(async ({ db, user }, { courseId }) => courseChat(db, user, courseId));
