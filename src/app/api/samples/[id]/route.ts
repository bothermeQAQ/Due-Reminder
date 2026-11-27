import { NextResponse, type NextRequest } from "next/server";
import { buildSampleFile } from "@/server/demo/samples";

/** Clearly-labelled sample files (fictional DEMO courses) generated relative to today. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const f = await buildSampleFile(id);
  if (!f) return NextResponse.json({ error: "Unknown sample" }, { status: 404 });
  return new NextResponse(typeof f.body === "string" ? f.body : Buffer.from(f.body), {
    headers: { "content-type": f.contentType, "content-disposition": `attachment; filename="${f.filename}"`, "cache-control": "no-store" },
  });
}
