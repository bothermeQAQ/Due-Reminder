import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { errorResponse } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";
import { buildCalendar, userIdForCalendarToken } from "@/server/services/calendar-export";

/** Private ICS subscription feed. The token is the only credential; rotating it in Settings revokes old links. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    const clean = token.replace(/\.ics$/, "");
    const db = getDb();
    await rateLimit(db, `calendar:${clean.slice(0, 12)}`, 120, 3600);
    const userId = await userIdForCalendarToken(db, clean);
    if (!userId) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return new NextResponse(await buildCalendar(db, userId), {
      headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300", "x-robots-tag": "noindex" },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
