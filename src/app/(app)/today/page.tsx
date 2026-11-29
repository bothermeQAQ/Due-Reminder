"use client";
import Link from "next/link";
import { DateTime } from "luxon";
import { useMemo } from "react";
import { useApi } from "@/lib/api";
import { fmtChangeValue, relative } from "@/lib/format";
import { dueParts, eventDateTime, eventIso, groupByDay } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { DashboardDTO } from "@/lib/types";
import { CourseDot, Empty, LinkButton, PageTitle, Skeleton, StatusLine, cn } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useInspector } from "@/components/app/Inspector";
import { QuickAdd } from "@/components/app/QuickAdd";
import { TaskList, type ListGroup } from "@/components/tasks/TaskList";

function MarginHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 border-b border-line pb-1.5 text-small font-semibold text-ink">{children}</h2>;
}

function SourcesHealth({ d }: { d: DashboardDTO }) {
  const { summary } = useAppData();
  const connected = d.sources.filter((s) => ["connected", "syncing", "error", "authorization_required"].includes(s.status));
  const problems = summary?.sourceProblems ?? [];
  return (
    <section>
      <MarginHeading>Sources</MarginHeading>
      {connected.length === 0 ? (
        <p className="text-small text-ink-3">
          Nothing syncs automatically yet.{" "}
          <Link href="/sources" className="text-accent-text hover:underline">
            Connect Canvas
          </Link>
        </p>
      ) : (
        <ul className="space-y-1.5">
          {connected.map((s) => (
            <li key={s.kind}>
              <Link href={`/sources#${s.kind}`} className="block hover:underline">
                <StatusLine tone={s.status === "error" || s.status === "authorization_required" ? "error" : "ok"}>
                  {s.name}
                  {s.status === "authorization_required" ? " — needs you to sign in again" : s.status === "error" ? " — couldn’t sync" : s.lastSyncedAt ? ` · synced ${relative(s.lastSyncedAt)}` : " · not synced yet"}
                </StatusLine>
              </Link>
            </li>
          ))}
          {problems.length > 0 && (
            <li className="pt-1 text-meta text-ink-3">
              {problems.length} connection{problems.length > 1 ? "s need" : " needs"} attention.
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

export default function TodayPage() {
  const { tz, term } = useAppData();
  const { data: d, error } = useApi<DashboardDTO>("/api/dashboard", { refreshInterval: 60_000 });
  const inspector = useInspector();
  const now = useNow();

  const groups = useMemo<ListGroup[]>(() => {
    if (!d) return [];
    const g: ListGroup[] = [];
    if (d.overdue.length) g.push({ key: "overdue", label: "Overdue", tone: "danger", items: d.overdue, aside: "still worth doing" });
    const anythingElse = d.overdue.length + d.week.length > 0;
    g.push({ key: "today", label: "Today", items: d.today, dateMode: "time", emptyText: anythingElse ? "Nothing is due today." : undefined });
    for (const day of groupByDay(d.week, tz, now)) g.push({ ...day, dateMode: "time" });
    if (d.needsDate.length) g.push({ key: "nodate", label: "No date yet", items: d.needsDate, collapsed: d.needsDate.length > 3 });
    if (d.completed.length) g.push({ key: "done", label: "Done recently", items: d.completed, collapsed: true });
    if (d.past.length) g.push({ key: "past", label: "Past, status unknown", items: d.past, collapsed: true, aside: "older than 2 weeks · never alerted" });
    return g;
  }, [d, tz, now]);

  const local = DateTime.fromMillis(now, { zone: tz });
  const weekText = d?.term ? (d.term.inFinals ? "Finals week" : d.term.week !== null ? `Week ${d.term.week}` : null) : null;
  const sub = [local.toFormat("cccc, LLLL d"), weekText, d?.term?.name ?? term?.name].filter(Boolean).join(" · ");
  const attention = d ? d.conflicts.length + d.pendingReviewItems : 0;

  return (
    <div className="mx-auto max-w-[1080px]">
      <PageTitle title="Today" sub={sub} />
      <div className="margin-grid grid gap-x-12 gap-y-8 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0">
          <QuickAdd className="mb-6" />
          {error && <p className="text-danger">{(error as Error).message}</p>}
          {!d && !error && <Skeleton rows={6} />}
          {d && attention > 0 && (
            <div className="mb-6 space-y-1 rounded-control border border-line bg-surface px-3 py-2.5 text-small">
              {d.conflicts.length > 0 && (
                <p>
                  <span className="font-medium text-warn">{d.conflicts.length === 1 ? "Two sources disagree" : `${d.conflicts.length} disagreements between sources`}</span>
                  <span className="text-ink-2"> — {d.conflicts.slice(0, 2).map((c) => c.taskTitle).filter(Boolean).join(", ")}. </span>
                  <button type="button" className="text-accent-text hover:underline" onClick={() => inspector.open(d.conflicts[0].taskId)}>
                    Decide
                  </button>
                </p>
              )}
              {d.pendingReviewItems > 0 && (
                <p>
                  <span className="font-medium text-ink">
                    {d.pendingReviewItems} imported item{d.pendingReviewItems > 1 ? "s" : ""} waiting for you
                  </span>
                  <span className="text-ink-2"> — nothing is added until you confirm. </span>
                  <Link href="/review" className="text-accent-text hover:underline">
                    Review
                  </Link>
                </p>
              )}
            </div>
          )}
          {d && (
            <TaskList
              now={now}
              groups={groups}
              empty={
                <Empty action={d.sources.some((s) => s.status === "connected") ? undefined : <LinkButton href="/sources" variant="primary">Connect Canvas</LinkButton>}>
                  Nothing due in the next seven days.
                </Empty>
              }
            />
          )}
        </div>

        {d && (
          <aside aria-label="In the margin" className="space-y-8 xl:pt-1">
            <section>
              <MarginHeading>Exams ahead</MarginHeading>
              {d.exams.length === 0 ? (
                <p className="text-small text-ink-3">None in the next 30 days.</p>
              ) : (
                <ul className="space-y-2.5">
                  {d.exams.slice(0, 6).map((t) => {
                    const p = dueParts(t, tz, now);
                    const days = Math.round(eventDateTime(t, eventIso(t)!, tz).startOf("day").diff(local.startOf("day"), "days").days);
                    return (
                      <li key={t.id}>
                        <button type="button" onClick={() => inspector.open(t.id)} className="group block w-full text-left">
                          <span className="flex items-baseline gap-2">
                            <span className="min-w-0 flex-1 truncate text-body text-ink group-hover:underline">{t.title}</span>
                            <span className={cn("shrink-0 text-meta tnum", days <= 3 ? "font-medium text-exam" : "text-ink-3")}>{days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days}d`}</span>
                          </span>
                          <span className="flex items-center gap-1.5 text-meta text-ink-3 tnum">
                            <CourseDot color={t.course?.color} size={7} />
                            {t.course?.code ?? "No course"} · {p.day}
                            {p.time ? ` · ${p.time}` : ""}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section>
              <MarginHeading>Changed this week</MarginHeading>
              {d.recentChanges.length === 0 ? (
                <p className="text-small text-ink-3">No deadline changes in the last 14 days.</p>
              ) : (
                <ul className="space-y-2.5">
                  {d.recentChanges.slice(0, 5).map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => inspector.open(c.taskId)} className="group block w-full text-left">
                        <span className="block truncate text-body text-ink group-hover:underline">{c.taskTitle}</span>
                        <span className="block text-meta text-ink-3 tnum">
                          {c.field === "lifecycle" ? (c.newValue === "cancelled" ? "Cancelled" : c.newValue === "removed_at_source" ? "Removed at the source" : "Restored") : `${c.field === "late_due_at" ? "Late deadline" : "Due"} ${fmtChangeValue(c.field, c.oldValue, tz)} → ${fmtChangeValue(c.field, c.newValue, tz)}`}
                          {" · "}
                          {relative(c.changedAt)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <SourcesHealth d={d} />

            {!d.user.isDemo && d.setup.some((s) => !s.done) && (
              <section>
                <MarginHeading>Setup</MarginHeading>
                <ul className="space-y-1.5 text-small">
                  {d.setup.map((s) => (
                    <li key={s.id} className="flex items-start gap-2">
                      <span aria-hidden className={cn("mt-[5px] h-2 w-2 shrink-0 rounded-full border", s.done ? "border-accent bg-accent" : "border-ink-3")} />
                      {s.done ? (
                        <span className="text-ink-3 line-through decoration-ink-3/40">{s.label}</span>
                      ) : (
                        <Link href={s.href} className="text-ink-2 hover:text-ink hover:underline">
                          {s.label}
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
