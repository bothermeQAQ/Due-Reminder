"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowRight, BookOpen, CalendarClock, CheckCircle2, Circle, Clock, GraduationCap, History, Inbox, ListTodo, PartyPopper, Plug, TriangleAlert } from "lucide-react";
import { DateTime } from "luxon";
import { useMemo, useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { fmtChangeValue, relative, SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import { BUCKET_LABEL, dueLabel, groupByBucket } from "@/lib/tasks";
import type { DashboardDTO, TaskDTO } from "@/lib/types";
import { Button, Card, cn, EmptyState, ListSkeleton, Skeleton } from "@/components/ui";
import { TaskRow } from "@/components/tasks/TaskRow";
import { StatusBadge } from "@/components/tasks/badges";

function greeting(hour: number) {
  return hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function Stat({ label, value, icon: Icon, tone, href }: { label: string; value: number; icon: typeof Clock; tone: string; href: string }) {
  return (
    <Link href={href} className="group rounded-xl bg-white p-2.5 shadow-card ring-1 ring-slate-200/70 transition hover:ring-slate-300 sm:p-3.5">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-medium text-slate-500 sm:text-[12px]">{label}</span>
        <span className={cn("hidden h-7 w-7 shrink-0 place-items-center rounded-lg sm:grid", tone)}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-0.5 text-xl font-semibold tabular-nums text-slate-900 sm:mt-1.5 sm:text-2xl">{value}</p>
    </Link>
  );
}

function NextUp({ t, tz }: { t: TaskDTO; tz: string }) {
  const path = usePathname();
  const sp = useSearchParams();
  const [now] = useState(() => Date.now());
  const p = new URLSearchParams(sp.toString());
  p.set("task", t.id);
  const d = dueLabel(t, tz, now);
  const color = t.course?.color ?? "#6366f1";
  return (
    <Link href={`${path}?${p}`} scroll={false} className="block overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-slate-200/70 transition hover:ring-slate-300">
      <div className="h-1" style={{ background: color }} />
      <div className="flex flex-wrap items-center gap-4 p-4 sm:p-5">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-slate-500">Next up</p>
          <p className="mt-1 truncate text-lg font-semibold text-slate-900">{t.title}</p>
          <p className="mt-0.5 text-[13px] text-slate-500">
            <span className="font-medium" style={{ color }}>
              {t.course?.code ?? "No course"}
            </span>{" "}
            · {TYPE_LABELS[t.type]}
            {t.lateDueAt ? " · late window available" : ""}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[15px] font-semibold text-slate-900">{d.primary}</p>
          <p className="text-[13px] font-medium text-amber-600">{d.secondary}</p>
        </div>
      </div>
    </Link>
  );
}

function SetupChecklist({ items }: { items: DashboardDTO["setup"] }) {
  const done = items.filter((i) => i.done).length;
  return (
    <Card title="Get set up" subtitle={`${done} of ${items.length} done`}>
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ul className="space-y-1">
        {items.map((i) => (
          <li key={i.id}>
            <Link href={i.href} className={cn("-mx-2 flex items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-slate-50", i.done && "opacity-60")}>
              {i.done ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" />}
              <span className="min-w-0">
                <span className={cn("block text-[13px] font-medium", i.done ? "text-slate-500 line-through" : "text-slate-800")}>{i.label}</span>
                {!i.done && <span className="block text-[12px] text-slate-500">{i.description}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-7 w-64" />
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-20 rounded-xl" />
        ))}
      </div>
      <Card>
        <ListSkeleton rows={5} />
      </Card>
    </div>
  );
}

export default function DashboardPage() {
  const { data: d, error } = useApi<DashboardDTO>("/api/dashboard", { refreshInterval: 60_000 });
  const [now] = useState(() => Date.now());
  const grouped = useMemo(() => (d ? groupByBucket(d.upcoming.concat(d.today), d.timezone, now) : []), [d, now]);
  if (error) return <p className="text-red-600">{(error as Error).message}</p>;
  if (!d) return <DashboardSkeleton />;
  const tz = d.timezone;
  const local = DateTime.fromISO(d.now, { zone: tz });
  const name = d.user.isDemo ? null : d.user.name?.split(" ")[0] ?? null;
  const setupIncomplete = !d.user.isDemo && d.setup.some((s) => !s.done);
  const empty = d.today.length + d.upcoming.length + d.overdue.length + d.exams.length + d.needsDate.length === 0;
  return (
    <>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          {greeting(local.hour)}
          {name ? `, ${name}` : ""}
        </h1>
        <p className="mt-1 text-[14px] text-slate-500">
          {local.toFormat("cccc, LLLL d")}
          {d.term && <> · {d.term.inFinals ? `Finals week · ${d.term.name}` : d.term.week !== null ? `Week ${d.term.week} of ${d.term.name}` : d.term.name}</>}
        </p>
      </div>

      <div className="mb-6 grid grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-5">
        <Stat label="Due today" value={d.stats.dueToday} icon={Clock} tone="bg-amber-50 text-amber-600" href="/tasks" />
        <Stat label="Next 7 days" value={d.stats.dueThisWeek} icon={ListTodo} tone="bg-brand-50 text-brand-600" href="/calendar" />
        <Stat label="Overdue" value={d.stats.overdue} icon={TriangleAlert} tone="bg-red-50 text-red-600" href="/tasks?status=overdue" />
        <Stat label="Exams soon" value={d.stats.examsSoon} icon={GraduationCap} tone="bg-violet-50 text-violet-600" href="/calendar" />
        <Stat label="To review" value={d.stats.toReview} icon={Inbox} tone="bg-emerald-50 text-emerald-600" href="/review" />
      </div>

      {d.conflicts.length > 0 && (
        <Link href={`/dashboard?task=${d.conflicts[0].taskId}`} scroll={false} className="mb-4 flex items-center gap-3 rounded-xl bg-amber-50 p-3.5 text-[14px] text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100/70">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
          <span className="flex-1">
            <strong>{d.conflicts.length}</strong> deadline{d.conflicts.length > 1 ? "s" : ""} where your sources disagree, starting with “{d.conflicts[0].taskTitle}”. You decide which one is right.
          </span>
          <ArrowRight className="h-4 w-4" />
        </Link>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 lg:col-span-2">
          {d.nextUp && <NextUp t={d.nextUp} tz={tz} />}

          {empty ? (
            <Card>
              <EmptyState
                icon={d.user.isDemo ? PartyPopper : Plug}
                title="No deadlines yet"
                description="Connect Canvas or import a syllabus, an email or a course website — Due Reminder will collect the deadlines for you."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <Link href="/integrations">
                      <Button variant="primary">Connect a source</Button>
                    </Link>
                    <Link href="/review">
                      <Button>Import a file</Button>
                    </Link>
                  </div>
                }
              />
            </Card>
          ) : (
            <Card title="Coming up" icon={CalendarClock} actions={<Link href="/calendar" className="text-[12px] font-medium text-brand-600 hover:underline">Calendar →</Link>}>
              {grouped.length === 0 ? (
                <EmptyState compact icon={CheckCircle2} title="Nothing due in the next two weeks" description="Enjoy the breathing room." />
              ) : (
                <div className="space-y-4">
                  {grouped.map((g) => (
                    <div key={g.bucket}>
                      <p className="mb-1 text-[12px] font-semibold text-slate-500">
                        {BUCKET_LABEL[g.bucket]} <span className="font-normal text-slate-400">· {g.items.length}</span>
                      </p>
                      <ul>
                        {g.items.map((t) => (
                          <TaskRow key={t.id} t={t} tz={tz} />
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}

          {d.overdue.length > 0 && (
            <Card
              title={<span className="text-red-600">Overdue · {d.overdue.length}</span>}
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
              <ul>
                {d.overdue.slice(0, 8).map((t) => (
                  <TaskRow key={t.id} t={t} tz={tz} />
                ))}
              </ul>
              {d.overdue.length > 8 && (
                <Link href="/tasks?status=overdue" className="mt-2 block text-center text-[12px] font-medium text-brand-600 hover:underline">
                  See all {d.overdue.length}
                </Link>
              )}
            </Card>
          )}

          {d.needsDate.length > 0 && (
            <Card title="Needs a date" icon={BookOpen} subtitle="Only “Week N”, “finals week” or “TBD” is known — nothing has been guessed.">
              <ul>
                {d.needsDate.map((t) => (
                  <TaskRow key={t.id} t={t} tz={tz} compact />
                ))}
              </ul>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-5">
          {setupIncomplete && <SetupChecklist items={d.setup} />}

          <Card title="Exams" icon={GraduationCap}>
            {d.exams.length === 0 ? (
              <p className="py-2 text-[13px] text-slate-500">No exams found yet.</p>
            ) : (
              <ul>
                {d.exams.slice(0, 5).map((t) => (
                  <TaskRow key={t.id} t={t} tz={tz} compact stacked />
                ))}
              </ul>
            )}
          </Card>

          <Card title="Recent changes" icon={History}>
            {d.recentChanges.length === 0 ? (
              <p className="py-2 text-[13px] text-slate-500">No deadline changes in the last 2 weeks.</p>
            ) : (
              <ul className="space-y-3">
                {d.recentChanges.slice(0, 6).map((c) => (
                  <li key={c.id} className="text-[13px]">
                    <Link href={`/dashboard?task=${c.taskId}`} scroll={false} className="font-medium text-slate-800 hover:text-brand-700">
                      {c.taskTitle}
                    </Link>
                    <p className="text-slate-600">
                      <span className="text-slate-400">{c.field === "due_at" ? "Due" : c.field === "late_due_at" ? "Late deadline" : "Status"}:</span>{" "}
                      {c.field === "lifecycle" ? fmtChangeValue(c.field, c.newValue, tz) : c.oldValue ? (
                        <>
                          <span className="text-slate-400 line-through">{fmtChangeValue(c.field, c.oldValue, tz)}</span> → {fmtChangeValue(c.field, c.newValue, tz)}
                        </>
                      ) : (
                        fmtChangeValue(c.field, c.newValue, tz)
                      )}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {relative(c.changedAt)} · {c.kind === "user" ? "edited by you" : SOURCE_NAMES[c.sourceType ?? ""] ?? c.sourceType}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Sources" icon={Plug} actions={<Link href="/integrations" className="text-[12px] font-medium text-brand-600 hover:underline">Manage</Link>}>
            <ul className="divide-y divide-slate-100">
              {d.sources.map((s) => (
                <li key={s.kind} className="flex items-center justify-between gap-2 py-2 text-[13px]">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800">{s.name}</p>
                    <p className="truncate text-[11px] text-slate-400">{s.lastSyncedAt ? `Synced ${relative(s.lastSyncedAt)}` : s.kind === "syllabus" || s.kind === "gradescope" ? "Import when you need it" : "—"}</p>
                  </div>
                  {s.kind === "syllabus" || s.kind === "gradescope" ? <span className="text-[11px] text-slate-400">Import only</span> : <StatusBadge status={s.status} />}
                </li>
              ))}
            </ul>
          </Card>

          {d.completed.length > 0 && (
            <Card title="Recently done" icon={CheckCircle2}>
              <ul>
                {d.completed.slice(0, 5).map((t) => (
                  <TaskRow key={t.id} t={t} tz={tz} compact stacked />
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
