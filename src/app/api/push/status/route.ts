import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/server/auth/session";
import { publicRoute, readJson } from "@/server/http";
import { browserPushStatus, pushStatusSchema } from "@/server/services/notifications";

// Keep push endpoints and keys out of URLs. Never return an account or subscription identifier.
export const POST = publicRoute(async ({ db, req }) => {
  const check = await readJson(req, pushStatusSchema, 8192);
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return browserPushStatus(db, token, check);
});
