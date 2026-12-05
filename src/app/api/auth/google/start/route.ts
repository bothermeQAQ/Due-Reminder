import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { googleAuthorizeUrl, googleSignInConfig, s256 } from "@/server/auth/providers";
import { bindFlowToBrowser, loginError, redirectTo, redirectToApp, startOnAppHost } from "@/server/auth/flow-http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { randomToken } from "@/server/security/crypto";
import { startFlow } from "@/server/services/sign-in";

/**
 * Starts "Continue with Google". Web: `?mode=login|link&tz=`. iOS (inside ASWebAuthenticationSession):
 * `?client=ios&mode=login|link&challenge=<S256 of the app's verifier>`.
 */
export async function GET(req: NextRequest) {
  const moved = startOnAppHost(req);
  if (moved) return moved;
  const q = req.nextUrl.searchParams;
  const client = q.get("client") === "ios" ? "ios" : "web";
  const mode = q.get("mode") === "link" ? "link" : "login";
  const fail = (code: string) => (client === "ios" ? redirectToApp({ error: code }) : redirectTo(req, loginError(code)));
  const cfg = googleSignInConfig();
  if (!cfg) return fail("unavailable");
  const db = getDb();
  try {
    await rateLimit(db, `signin:${clientIp(req.headers)}`, 30, 600);
  } catch {
    return fail("rate_limited");
  }
  const challenge = q.get("challenge") ?? "";
  if (client === "ios" && !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail("failed");
  // A web link attaches to the account signed in here; the app confirms its link with its own session later.
  let userId: string | null = null;
  if (mode === "link" && client === "web") {
    const user = await currentUser(db);
    if (!user) return redirectTo(req, "/login");
    userId = user.id;
  }
  const tz = q.get("tz")?.slice(0, 64) || undefined;
  const codeVerifier = randomToken(48);
  const { state, nonce } = await startFlow(db, "google", { mode, client, ...(client === "ios" ? { challenge } : {}), timezone: tz }, { userId, codeVerifier });
  await bindFlowToBrowser("google", state);
  return NextResponse.redirect(googleAuthorizeUrl(cfg, { state, nonce, codeChallenge: s256(codeVerifier) }));
}
