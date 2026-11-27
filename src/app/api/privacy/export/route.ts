import { NextResponse } from "next/server";
import { authed } from "@/server/http";
import { exportData } from "@/server/services/accounts";

export const GET = authed(async ({ db, user }) =>
  new NextResponse(JSON.stringify(await exportData(db, user.id), null, 2), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="due-reminder-export-${new Date().toISOString().slice(0, 10)}.json"` },
  }),
);
