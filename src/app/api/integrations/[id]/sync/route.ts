import { authed } from "@/server/http";
import { runSync } from "@/server/services/integrations";
import { rateLimit } from "@/server/security/rate-limit";

export const POST = authed<{ id: string }>(async ({ db, user }, { id }) => {
  await rateLimit(db, `sync:${user.id}`, 30, 600);
  return runSync(db, id, user.id, "manual");
});
