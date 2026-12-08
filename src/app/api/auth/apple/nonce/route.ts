import { publicRoute } from "@/server/http";
import { ApiError } from "@/server/errors";
import { appleConfig } from "@/server/auth/providers";
import { currentUser } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { issueAppleNonce } from "@/server/services/sign-in";

/** A single-use nonce for the native Sign in with Apple button (the app sends its SHA-256 to Apple). */
export const POST = publicRoute(async ({ db, req }) => {
  if (!appleConfig()?.bundleId) throw new ApiError(404, "Sign in with Apple isn't available.", "unavailable");
  await rateLimit(db, `signin:${clientIp(req.headers)}`, 30, 600);
  const user = await currentUser(db);
  return { nonce: await issueAppleNonce(db, user?.id ?? null) };
});
