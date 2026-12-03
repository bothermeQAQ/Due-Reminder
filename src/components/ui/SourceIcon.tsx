import Image from "next/image";
import { FileText, Globe, Mail, MessageSquare, Table2 } from "lucide-react";

const sourceAssets: Record<string, string> = {
  canvas: "canvas", canvas_ics: "canvas", canvas_api: "canvas",
  gradescope: "gradescope", gradescope_import: "gradescope", gradescope_email: "gradescope",
  gmail: "gmail", syllabus: "syllabus", syllabus_pdf: "syllabus", github: "github",
};

/** Decorative mark beside an explicit source name. Imported email and ordinary URLs keep neutral icons. */
export function SourceIcon({ source, small = false }: { source: string; small?: boolean }) {
  const asset = sourceAssets[source];
  const Fallback = source === "class_post" ? MessageSquare : source === "schedule_table" ? Table2 : source === "web" ? Globe : source.startsWith("email_") ? Mail : FileText;
  const size = small ? 15 : 24;
  return (
    <span aria-hidden="true" className={`inline-grid shrink-0 place-items-center bg-sidebar text-ink-2 ${small ? "size-6 rounded-lg" : "size-11 rounded-[14px]"}`}>
      {asset ? <Image unoptimized src={`/platforms/${asset}.svg`} alt="" width={size} height={size} className={`aspect-square object-contain ${asset === "github" ? "dark:invert" : ""}`} /> : <Fallback size={size} />}
    </span>
  );
}
