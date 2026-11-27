"use client";
import Link from "next/link";
import { AlertTriangle, Inbox } from "lucide-react";
import { api, refreshAll, useApi } from "@/lib/api";
import { fmtChangeValue, fmtDate, relative, SOURCE_NAMES } from "@/lib/format";
import type { DashboardDTO, TaskDTO } from "@/lib/types";
import { Button, Card, Empty, Spinner } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { TaskRow } from "@/components/tasks/TaskRow";
import { CourseBadge, StatusBadge } from "@/components/tasks/badges";

function List({ items, tz, empty, limit = 8 }: { items: TaskDTO[]; tz: string; empty: string; limit?: number }) {
  if (!items.length) return <Empty>{empty}</Empty>;
  return (
    <ul className="divide-y divide-slate-100">
      {items.slice(0, limit).map((t) => (
        <TaskRow key={t.id} t={t} tz={tz} />
      ))}
      {items.length > limit && (
        <li className="pt-2 text-center text-xs text-slate-500">
          <Link href="/tasks" className="hover:underline">
            +{items.length - limit} more
          </Link>
        </li>
      )}
    </ul>
  );
}

export default function DashboardPage() {
  const { data: d, error } = useApi<DashboardDTO>("/api/dashboard", { refreshInterval: 60_000 });
  if (error) return <p className="text-red-600">{(error as Error).message}</p>;
  if (!d) return <Spinner />;
  const tz = d.timezone;
  return (
    <>
      <PageHeader title="Dashboard" description={`Today is ${fmtDate(d.now, tz, { allDay: true })} · ${tz}`} />
      {(d.conflicts.length > 0 || d.pendingReviewItems > 0) && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          {d.conflicts.length > 0 && (
            <Link href={`/tasks?task=${d.conflicts[0].taskId}`} className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 hover:bg-amber-100">
              <AlertTriangle className="h-5 w-5" />
              <span>
                <strong>{d.conflicts.length}</strong> deadline{d.conflicts.length > 1 ? "s" : ""} where sources disagree — e.g. “{d.conflicts[0].taskTitle}”. Review and choose.
              </span>
            </Link>
          )}
          {d.pendingReviewItems > 0 && (
            <Link href="/review" className="flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 hover:bg-blue-100">
              <Inbox className="h-5 w-5" />
              <span>
                <strong>{d.pendingReviewItems}</strong> extracted item{d.pendingReviewItems > 1 ? "s" : ""} waiting for your review.
              </span>
            </Link>
          )}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card title={`Due today (${d.today.length})`}>
            <List items={d.today} tz={tz} empty="Nothing due today." />
          </Card>
          {d.overdue.length > 0 && (
            <Card
              title={<span className="text-red-700">Overdue ({d.overdue.length})</span>}
              subtitle="Past deadlines not marked done or submitted."
              actions={
                d.overdue.length > 1 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (!confirm(`Mark all ${d.overdue.length} overdue items as done?`)) return;
                      for (const t of d.overdue) await api(`/api/tasks/${t.id}`, { method: "PATCH", json: { status: "done" } });
                      await refreshAll();
                    }}
                  >
                    Mark all done
                  </Button>
                ) : undefined
              }
            >
              <List items={d.overdue} tz={tz} empty="" />
            </Card>
          )}
          <Card title={`Upcoming — next 14 days (${d.upcoming.length})`}>
            <List items={d.upcoming} tz={tz} empty="No upcoming deadlines in the next two weeks." limit={12} />
          </Card>
          <Card title="Upcoming exams">
            <List items={d.exams} tz={tz} empty="No exams found yet." />
          </Card>
          {d.needsDate.length > 0 && (
            <Card title="Needs a date" subtitle="Items with only “Week N”, “finals week” or “TBD” — no date has been guessed.">
              <List items={d.needsDate} tz={tz} empty="" />
            </Card>
          )}
        </div>
        <div className="min-w-0 space-y-4">
          <Card title="Recent deadline changes">
            {d.recentChanges.length === 0 ? (
              <Empty>No changes in the last 2 weeks.</Empty>
            ) : (
              <ul className="space-y-3">
                {d.recentChanges.map((c) => (
                  <li key={c.id} className="text-sm">
                    <Link href={`/dashboard?task=${c.taskId}`} scroll={false} className="font-medium hover:underline">
                      {c.taskTitle}
                    </Link>{" "}
                    <CourseBadge course={c.course} />
                    <p className="text-xs text-slate-600">
                      <span className="font-medium">{c.field === "due_at" ? "Due" : c.field === "late_due_at" ? "Late deadline" : "Status"}:</span>{" "}
                      {c.field === "lifecycle" ? `now ${fmtChangeValue(c.field, c.newValue, tz)}` : c.oldValue ? `${fmtChangeValue(c.field, c.oldValue, tz)} → ${fmtChangeValue(c.field, c.newValue, tz)}` : `set to ${fmtChangeValue(c.field, c.newValue, tz)}`}
                    </p>
                    <p className="text-xs text-slate-400">
                      {relative(c.changedAt)} · {c.kind === "user" ? "edited by you" : SOURCE_NAMES[c.sourceType ?? ""] ?? c.sourceType}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Data sources" actions={<Link href="/integrations" className="text-xs text-blue-700 hover:underline">Manage</Link>}>
            <ul className="space-y-2.5">
              {d.sources.map((s) => (
                <li key={s.kind} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{s.name}</span>
                    {s.kind === "syllabus" ? <span className="text-xs text-slate-500">Import only</span> : s.kind === "gradescope" ? <span className="text-xs text-slate-500">Import only (no API)</span> : <StatusBadge status={s.status} />}
                  </div>
                  <p className="text-xs text-slate-500">{s.lastSyncedAt ? `Last synced ${relative(s.lastSyncedAt)}` : s.detail}</p>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Recently completed or submitted">
            <List items={d.completed} tz={tz} empty="Nothing completed yet." limit={5} />
          </Card>
        </div>
      </div>
    </>
  );
}
