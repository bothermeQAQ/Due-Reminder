import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { appleConfig, appleExchangeCode, verifyAppleIdToken } from "@/server/auth/providers";
import { browserStartedFlow, loginError, redirectTo } from "@/server/auth/flow-http";
import { errorCode, finishWebSignIn } from "@/server/auth/finish-web";
import { consumeFlow } from "@/server/services/sign-in";
import { readBoundedBody } from "@/server/http";

function nameFrom(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = JSON.parse(raw) as { name?: { firstName?: string; lastName?: string } };
    return [u.name?.firstName, u.name?.lastName].filter(Boolean).join(" ").trim().slice(0, 100) || null;
  } catch {
    return null;
  }
}

/**
 * Apple posts here (response_mode=form_post), so this route skips the same-origin check; the state,
 * its browser cookie and the nonce inside Apple's signed ID token protect it instead.
 */
export async function POST(req: NextRequest) {
  const db = getDb();
  const form = new URLSearchParams(new TextDecoder().decode(await readBoundedBody(req, 32 * 1024)));
  const state = form.get("state");
  if (!(await browserStartedFlow(req, "apple", state))) return redirectTo(req, loginError("invalid_state"));
  let flow;
  try {
    flow = await consumeFlow(db, "apple", state!);
  } catch {
    return redirectTo(req, loginError("invalid_state"));
  }
  const fail = (code: string) => redirectTo(req, flow.data.mode === "link" ? `/settings?error=${code}#sign-in` : loginError(code));
  if (form.get("error")) return fail(form.get("error") === "user_cancelled_authorize" ? "cancelled" : "failed");
  const cfg = appleConfig();
  const idToken = form.get("id_token");
  const code = form.get("code");
  if (!cfg?.servicesId || !idToken || !code) return fail("failed");
  try {
    const identity = await verifyAppleIdToken(idToken, cfg.servicesId, flow.data.nonce);
    identity.name = nameFrom(form.get("user"));
    // The refresh token is kept only so the grant can be revoked when the account is deleted.
    const tokens = await appleExchangeCode(cfg, cfg.servicesId, code, cfg.redirectUri).catch(() => null);
    const secret = tokens?.refreshToken ? { clientId: cfg.servicesId, refreshToken: tokens.refreshToken } : null;
    return finishWebSignIn(req, db, flow, identity, secret);
  } catch (e) {
    return fail(errorCode(e));
  }
}
