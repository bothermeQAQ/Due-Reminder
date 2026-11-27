import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { tick } from "@/server/jobs/tick";
import { safeEqual } from "@/server/security/crypto";

/** Background tick for hosted schedulers (Vercel Cron sends GET with `Authorization: Bearer $CRON_SECRET`). */
async function handle(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const result = await tick(getDb());
  return NextResponse.json(result);
}

export const GET = handle;
export const POST = handle;
export const dynamic = "force-dynamic";
