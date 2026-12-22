import { z } from "zod";
import { cookies } from "next/headers";
import { authed, readJson } from "@/server/http";
import { SESSION_COOKIE } from "@/server/auth/session";
import { ApiError } from "@/server/errors";
import { deletePushSubscription, PUSH_COOKIE, pushSubSchema, savePushSubscription } from "@/server/services/notifications";

const accountId = z.uuid().optional();

export const POST = authed(async ({ db, user, req }) => {
  const sub = await readJson(req, pushSubSchema.extend({ accountId }));
  if (sub.accountId && sub.accountId !== user.id) throw new ApiError(409, "Your account changed. Reload this page.");
  const jar = await cookies();
  const id = await savePushSubscription(db, user, sub, req.headers.get("user-agent"), jar.get(SESSION_COOKIE)?.value);
  jar.set(PUSH_COOKIE, id, { httpOnly: true, path: "/api", sameSite: "lax", secure: req.nextUrl.protocol === "https:", maxAge: 30 * 24 * 3600 });
  return { ok: true };
});

export const DELETE = authed(async ({ db, user, req }) => {
  const { endpoint, accountId: expected } = await readJson(req, z.object({ endpoint: z.string().min(1).max(2000), accountId }));
  if (expected && expected !== user.id) throw new ApiError(409, "Your account changed. Reload this page.");
  await deletePushSubscription(db, user.id, endpoint);
  (await cookies()).set(PUSH_COOKIE, "", { path: "/api", maxAge: 0, httpOnly: true, sameSite: "lax" });
  return { ok: true };
});
