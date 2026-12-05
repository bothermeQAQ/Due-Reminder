import { z } from "zod";
import { publicRoute, readJson } from "@/server/http";
import { ApiError } from "@/server/errors";
import { appleConfig, appleExchangeCode, ProviderError, verifyAppleIdToken } from "@/server/auth/providers";
import { createSession, currentUser, setSessionCookie } from "@/server/auth/session";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { sha256 } from "@/server/security/crypto";
import { consumeAppleNonce, linkIdentity, signInWithIdentity } from "@/server/services/sign-in";

const schema = z.object({
  identityToken: z.string().min(20).max(8000),
  authorizationCode: z.string().min(10).max(2000),
  nonce: z.string().min(16).max(100),
  name: z.string().trim().max(100).optional(),
  mode: z.enum(["login", "link"]).default("login"),
  timezone: z.string().max(64).optional(),
});

/** The iOS app's Sign in with Apple button posts the credential here. */
export const POST = publicRoute(async ({ db, req }) => {
  const cfg = appleConfig();
  if (!cfg?.bundleId) throw new ApiError(404, "Sign in with Apple isn't available.", "unavailable");
  await rateLimit(db, `signin:${clientIp(req.headers)}`, 30, 600);
  const input = await readJson(req, schema);
  const issued = await consumeAppleNonce(db, input.nonce);
  let identity;
  try {
    // The app sent Apple the SHA-256 of the nonce, so that is what the token carries.
    identity = await verifyAppleIdToken(input.identityToken, cfg.bundleId, sha256(input.nonce));
  } catch (e) {
    throw new ApiError(401, "Apple couldn't confirm this sign-in. Try again.", e instanceof ProviderError ? e.code : "invalid_token");
  }
  identity.name = input.name || null;
  const tokens = await appleExchangeCode(cfg, cfg.bundleId, input.authorizationCode).catch(() => null);
  const secret = tokens?.refreshToken ? { clientId: cfg.bundleId, refreshToken: tokens.refreshToken } : null;
  if (input.mode === "link") {
    const user = await currentUser(db);
    if (!user || user.id !== issued.userId) throw new ApiError(401, "Please sign in.", "unauthenticated");
    await linkIdentity(db, user, identity, { secret });
    return { ok: true };
  }
  const { user, created } = await signInWithIdentity(db, identity, { timezone: input.timezone, secret });
  const s = await createSession(db, user.id, req.headers.get("user-agent"));
  await setSessionCookie(s.token, s.expiresAt);
  return { ok: true, created, user: { id: user.id, email: user.email } };
});
