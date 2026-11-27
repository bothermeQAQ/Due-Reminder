import { authed, demoGuard } from "@/server/http";
import { startGmailOAuth } from "@/server/services/integrations";

export const POST = authed(async ({ db, user }) => {
  demoGuard(user, "connect Gmail");
  return { url: await startGmailOAuth(db, user) };
});
