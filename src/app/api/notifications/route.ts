import { authed } from "@/server/http";
import { listNotifications } from "@/server/services/notifications";

export const GET = authed(async ({ db, user }) => listNotifications(db, user.id));
