import { FILE_KINDS } from "@/lib/import-kinds";
import { authed, ApiError, readBoundedBody } from "@/server/http";
import { importUpload, UPLOAD_LIMITS, type UploadKind } from "@/server/services/uploads";
import { rateLimit } from "@/server/security/rate-limit";

export const POST = authed(async ({ db, user, req }) => {
  await rateLimit(db, `upload:${user.id}`, 60, 3600);
  const bytes = await readBoundedBody(req, UPLOAD_LIMITS.pdf * 5 + 100_000);
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: req.headers }).formData();
  } catch {
    throw new ApiError(400, "Invalid file upload.");
  }
  const files = form.getAll("files").filter((f): f is File => typeof f !== "string");
  if (files.length === 0) throw new ApiError(400, "Choose at least one file.");
  if (files.length > 5) throw new ApiError(400, "Upload up to 5 files at a time.");
  const kind = (String(form.get("kind") ?? "auto") as UploadKind) || "auto";
  // Apps from 1.2 ask for items to be added at once, with only exceptions in Review.
  const route = form.get("route") === "1";
  if (!FILE_KINDS.includes(kind)) throw new ApiError(400, "Unknown import type.");
  const results = [];
  for (const f of files) {
    if (f.size > UPLOAD_LIMITS.pdf) throw new ApiError(413, `${f.name} is too large (max 15 MB).`);
    results.push({
      fileName: f.name,
      ...(await importUpload(db, user, {
        kind,
        route,
        fileName: f.name.slice(0, 200),
        bytes: Buffer.from(await f.arrayBuffer()),
        mime: f.type,
        courseCode: (form.get("courseCode") as string) || null,
        courseName: (form.get("courseName") as string) || null,
        referenceDate: (form.get("referenceDate") as string) || null,
        termId: (form.get("termId") as string) || null,
      })),
    });
  }
  return { results };
});
