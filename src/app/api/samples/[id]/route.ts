import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { errorResponse } from "@/server/http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { buildSampleFile } from "@/server/demo/samples";

/** Clearly-labelled sample files (fictional DEMO courses) generated relative to today. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // PDF generation costs CPU; keep it to a human pace per address (audit E4).
    await rateLimit(getDb(), `samples:${clientIp(req.headers)}`, 60, 600);
  } catch (e) {
    return errorResponse(e);
  }
  const { id } = await params;
  const f = await buildSampleFile(id);
  if (!f) return NextResponse.json({ error: "Unknown sample" }, { status: 404 });
  return new NextResponse(typeof f.body === "string" ? f.body : Buffer.from(f.body), {
    headers: { "content-type": f.contentType, "content-disposition": `attachment; filename="${f.filename}"`, "cache-control": "no-store" },
  });
}
