import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { finishGmailOAuth, runSync } from "@/server/services/integrations";

/** Google redirects here after consent. Exchanges the code (PKCE), stores tokens encrypted, runs a first sync. */
export async function GET(req: NextRequest) {
  const base = process.env.APP_URL ?? req.nextUrl.origin;
  const db = getDb();
  const user = await currentUser(db);
  if (!user) return NextResponse.redirect(new URL("/login", base));
  const err = req.nextUrl.searchParams.get("error");
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (err || !code || !state) return NextResponse.redirect(new URL(`/sources?error=${encodeURIComponent(err === "access_denied" ? "Gmail access was not granted." : "Gmail authorization could not be completed.")}`, base));
  try {
    const id = await finishGmailOAuth(db, user, code, state);
    runSync(db, id, user.id, "connect").catch((e) => console.error("[gmail] first sync failed", e instanceof Error ? e.name : "UnknownError"));
    return NextResponse.redirect(new URL("/sources?connected=gmail", base));
  } catch {
    return NextResponse.redirect(new URL(`/sources?error=${encodeURIComponent("Could not connect Gmail. Try connecting again.")}`, base));
  }
}
