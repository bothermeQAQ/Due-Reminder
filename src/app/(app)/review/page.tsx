"use client";
import Link from "next/link";
import { useApi } from "@/lib/api";
import { fmtDate, SOURCE_NAMES } from "@/lib/format";
import type { ImportBatchDTO } from "@/lib/types";
import { Badge, Card, Empty, Spinner } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";
import { ImportPanel } from "@/components/review/ImportPanel";

export default function ReviewPage() {
  const tz = useTz();
  const { data: batches } = useApi<ImportBatchDTO[]>("/api/imports");
  const pending = (batches ?? []).filter((b) => b.status === "pending_review");
  const done = (batches ?? []).filter((b) => b.status !== "pending_review");
  const row = (b: ImportBatchDTO) => (
    <li key={b.id}>
      <Link href={`/review/${b.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 hover:bg-slate-50">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{b.label}</p>
          <p className="text-xs text-slate-500">
            {SOURCE_NAMES[b.sourceType] ?? b.sourceType} · {fmtDate(b.createdAt, tz)} · {b.counts.total} item(s)
          </p>
        </div>
        <span className="flex gap-1">
          {b.status === "pending_review" && <Badge color="blue">{b.counts.accepted} selected</Badge>}
          {b.status === "committed" && <Badge color="green">Imported</Badge>}
          {b.status === "discarded" && <Badge>Discarded</Badge>}
          {Boolean(b.meta?.duplicateOf) && <Badge color="yellow">Same file imported before</Badge>}
        </span>
      </Link>
    </li>
  );
  return (
    <>
      <PageHeader title="Import & review" description="Upload syllabi, calendar files, emails or Gradescope pages. Check each extracted item — course, title, dates, source and confidence — before it's imported." />
      <div className="space-y-4">
        <ImportPanel />
        <Card title={`Waiting for review (${pending.length})`} subtitle="Includes low-confidence items found by background syncs (Gmail, Canvas announcements, websites).">
          {!batches ? <Spinner /> : pending.length === 0 ? <Empty>Nothing to review.</Empty> : <ul className="divide-y divide-slate-100">{pending.map(row)}</ul>}
        </Card>
        <Card title="History">{!batches ? <Spinner /> : done.length === 0 ? <Empty>No past imports.</Empty> : <ul className="divide-y divide-slate-100">{done.slice(0, 20).map(row)}</ul>}</Card>
      </div>
    </>
  );
}
