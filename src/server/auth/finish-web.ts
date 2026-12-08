/** The end of a browser sign-in: open the account (login) or attach the identity (link), then redirect. */
import type { NextRequest, NextResponse } from "next/server";
import type { DB } from "../db/client";
import { ApiError } from "../errors";
import { createSession, currentUser, setSessionCookie } from "./session";
import { loginError, redirectTo, settingsResult } from "./flow-http";
import type { VerifiedIdentity } from "./providers";
import { linkIdentity, signInWithIdentity, type FlowData, type IdentitySecret } from "../services/sign-in";

export function errorCode(e: unknown): string {
  if (e instanceof ApiError && e.code) return e.code;
  if (e instanceof Error && e.name === "ProviderError") return (e as Error & { code: string }).code;
  return "failed";
}

export async function finishWebSignIn(
  req: NextRequest,
  db: DB,
  flow: { userId: string | null; data: FlowData },
  identity: VerifiedIdentity,
  secret: IdentitySecret | null = null,
): Promise<NextResponse> {
  if (flow.data.mode === "link") {
    const user = await currentUser(db);
    if (!user || user.id !== flow.userId) return redirectTo(req, loginError("session"));
    try {
      await linkIdentity(db, user, identity, { secret });
      return redirectTo(req, settingsResult({ linked: identity.provider }));
    } catch (e) {
      return redirectTo(req, settingsResult({ error: errorCode(e) }));
    }
  }
  try {
    const { user, created } = await signInWithIdentity(db, identity, { timezone: flow.data.timezone, secret });
    const s = await createSession(db, user.id, req.headers.get("user-agent"));
    await setSessionCookie(s.token, s.expiresAt);
    return redirectTo(req, created ? "/welcome" : "/today");
  } catch (e) {
    return redirectTo(req, loginError(errorCode(e)));
  }
}
