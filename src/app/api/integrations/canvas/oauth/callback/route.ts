import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { finishCanvasOAuth, runSync } from "@/server/services/integrations";

export async function GET(req: NextRequest) {
  const base = process.env.APP_URL ?? req.nextUrl.origin;
  const db = getDb();
  const user = await currentUser(db);
  if (!user) return NextResponse.redirect(new URL("/login", base));
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!code || !state) return NextResponse.redirect(new URL(`/integrations?error=${encodeURIComponent(req.nextUrl.searchParams.get("error") ?? "canvas_denied")}`, base));
  try {
    const id = await finishCanvasOAuth(db, user, code, state);
    await runSync(db, id, user.id, "connect");
    return NextResponse.redirect(new URL("/integrations?connected=canvas", base));
  } catch (e) {
    return NextResponse.redirect(new URL(`/integrations?error=${encodeURIComponent((e as Error).message.slice(0, 200))}`, base));
  }
}
