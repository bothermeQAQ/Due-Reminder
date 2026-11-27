import { cookies } from "next/headers";
import { publicRoute } from "@/server/http";
import { clearSessionCookie, destroySession, SESSION_COOKIE } from "@/server/auth/session";

export const POST = publicRoute(async ({ db }) => {
  const jar = await cookies();
  await destroySession(db, jar.get(SESSION_COOKIE)?.value);
  await clearSessionCookie();
  return { ok: true };
});
