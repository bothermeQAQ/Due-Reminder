import { cookies } from "next/headers";
import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { clearSessionCookie, destroySession, SESSION_COOKIE } from "@/server/auth/session";
import { deletePushSubscription, PUSH_COOKIE } from "@/server/services/notifications";

export const POST = publicRoute(async ({ db, req }) => {
  const jar = await cookies();
  // Native clients and older browsers send no push information. Never block logout on an invalid body.
  const body = await readJson(req, z.object({ pushEndpoint: z.string().max(2000).optional() }), 4096).catch(() => null);
  const userId = await destroySession(db, jar.get(SESSION_COOKIE)?.value);
  if (userId) await deletePushSubscription(db, userId, body?.pushEndpoint, jar.get(PUSH_COOKIE)?.value);
  jar.set(PUSH_COOKIE, "", { path: "/api", maxAge: 0, httpOnly: true, sameSite: "lax" });
  await clearSessionCookie();
  return { ok: true };
});
