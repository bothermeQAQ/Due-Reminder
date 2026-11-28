import { NextResponse } from "next/server";
import { authed } from "@/server/http";
import { buildCalendar } from "@/server/services/calendar-export";

export const GET = authed(async ({ db, user }) => {
  const body = await buildCalendar(db, user.id);
  return new NextResponse(body, {
    headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'attachment; filename="due-reminder.ics"', "cache-control": "no-store" },
  });
});
