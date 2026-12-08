import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { googleExchangeCode, googleSignInConfig, verifyGoogleIdToken } from "@/server/auth/providers";
import { browserStartedFlow, loginError, redirectTo, redirectToApp } from "@/server/auth/flow-http";
import { errorCode, finishWebSignIn } from "@/server/auth/finish-web";
import { consumeFlow, createHandoff } from "@/server/services/sign-in";

/** Google redirects here. Verifies state (and that this browser started it), the code (PKCE) and the ID token. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const state = q.get("state");
  const db = getDb();
  if (!(await browserStartedFlow(req, "google", state))) return redirectTo(req, loginError("invalid_state"));
  let flow;
  try {
    flow = await consumeFlow(db, "google", state!);
  } catch {
    return redirectTo(req, loginError("invalid_state"));
  }
  const ios = flow.data.client === "ios";
  const fail = (code: string) => (ios ? redirectToApp({ error: code }) : redirectTo(req, flow.data.mode === "link" ? `/settings?error=${code}#sign-in` : loginError(code)));
  const cfg = googleSignInConfig();
  const code = q.get("code");
  if (q.get("error")) return fail(q.get("error") === "access_denied" ? "cancelled" : "failed");
  if (!cfg || !code || !flow.codeVerifier) return fail("failed");
  try {
    const idToken = await googleExchangeCode(cfg, code, flow.codeVerifier);
    const identity = await verifyGoogleIdToken(cfg, idToken, flow.data.nonce);
    if (ios) return redirectToApp({ code: await createHandoff(db, { identity, mode: flow.data.mode, challenge: flow.data.challenge!, timezone: flow.data.timezone }) });
    return finishWebSignIn(req, db, flow, identity);
  } catch (e) {
    return fail(errorCode(e));
  }
}
