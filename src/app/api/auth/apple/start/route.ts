import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { appleAuthorizeUrl, appleConfig } from "@/server/auth/providers";
import { bindFlowToBrowser, loginError, redirectTo, startOnAppHost } from "@/server/auth/flow-http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { startFlow } from "@/server/services/sign-in";

/** Starts "Continue with Apple" on the web (`?mode=login|link&tz=`). The iOS app uses the native button. */
export async function GET(req: NextRequest) {
  const moved = startOnAppHost(req);
  if (moved) return moved;
  const q = req.nextUrl.searchParams;
  const mode = q.get("mode") === "link" ? "link" : "login";
  const cfg = appleConfig();
  if (!cfg?.servicesId) return redirectTo(req, loginError("unavailable"));
  const db = getDb();
  try {
    await rateLimit(db, `signin:${clientIp(req.headers)}`, 30, 600);
  } catch {
    return redirectTo(req, loginError("rate_limited"));
  }
  let userId: string | null = null;
  if (mode === "link") {
    const user = await currentUser(db);
    if (!user) return redirectTo(req, "/login");
    userId = user.id;
  }
  const { state, nonce } = await startFlow(db, "apple", { mode, client: "web", timezone: q.get("tz")?.slice(0, 64) || undefined }, { userId });
  await bindFlowToBrowser("apple", state);
  return NextResponse.redirect(appleAuthorizeUrl(cfg, { state, nonce }));
}
