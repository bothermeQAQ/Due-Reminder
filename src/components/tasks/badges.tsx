import { Badge } from "@/components/ui";
import { DATE_STATUS_LABEL, SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import type { IntegrationStatus, TaskDTO } from "@/lib/types";

export function CourseBadge({ course }: { course: TaskDTO["course"] }) {
  if (!course) return <Badge>No course</Badge>;
  return (
    <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold" style={{ background: `${course.color}1a`, color: course.color }} title={course.name ?? undefined}>
      <span className="h-2 w-2 rounded-full" style={{ background: course.color }} />
      {course.code}
    </span>
  );
}

export function TypeBadge({ type }: { type: TaskDTO["type"] }) {
  const exam = ["exam", "midterm", "final", "quiz"].includes(type);
  return <Badge color={exam ? "purple" : "gray"}>{TYPE_LABELS[type]}</Badge>;
}

export function DateStatusBadge({ status }: { status: TaskDTO["dateStatus"] }) {
  if (status === "confirmed") return null;
  return <Badge color={status === "tbd" || status === "week_only" ? "yellow" : "gray"}>{DATE_STATUS_LABEL[status]}</Badge>;
}

export function SourceBadges({ sources }: { sources: string[] }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {sources.map((s) => (
        <Badge key={s} color="blue">
          {SOURCE_NAMES[s] ?? s}
        </Badge>
      ))}
    </span>
  );
}

export function SubmissionBadge({ s }: { s: TaskDTO["submissionStatus"] }) {
  if (s === "unknown" || s === "not_submitted") return null;
  const color = s === "missing" ? "red" : s === "late" ? "yellow" : "green";
  return <Badge color={color}>{s === "graded" ? "Graded" : s === "submitted" ? "Submitted" : s === "missing" ? "Missing" : s === "late" ? "Late" : "Excused"}</Badge>;
}

const STATUS: Record<IntegrationStatus, { label: string; color: string }> = {
  not_connected: { label: "Not connected", color: "gray" },
  connected: { label: "Connected", color: "green" },
  syncing: { label: "Syncing…", color: "blue" },
  error: { label: "Error", color: "red" },
  authorization_required: { label: "Authorization required", color: "red" },
  configuration_required: { label: "Configuration required", color: "yellow" },
  unsupported: { label: "Direct API unsupported", color: "gray" },
};
export function StatusBadge({ status }: { status: IntegrationStatus }) {
  const s = STATUS[status] ?? STATUS.not_connected;
  return <Badge color={s.color}>{s.label}</Badge>;
}
