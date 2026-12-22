"use client";
import Link from "next/link";
import { SourceIcon } from "@/components/ui/SourceIcon";
import { DateTime } from "luxon";
import { useMemo } from "react";
import { useApi } from "@/lib/api";
import { fmtChangeValue, relative, SOURCE_NAMES } from "@/lib/format";
import { dueParts, eventDateTime, eventIso, groupByDay, groupByWeek, termWeeks, isComplete } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { DashboardDTO } from "@/lib/types";
import { CourseDot, Empty, LinkButton, LoadError, PageTitle, Skeleton, StatusLine, cn } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useInspector } from "@/components/app/Inspector";
import { QuickAdd } from "@/components/app/QuickAdd";
import { CopyForAIMenu } from "@/components/app/CopyForAI";
import { TaskList, type ListGroup } from "@/components/tasks/TaskList";

function MarginHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 text-body font-semibold text-ink">{children}</h2>;
}

/** "Due Tue Dec 1 → Wed Dec 2", or "Late deadline set: Thu Dec 3" when there was none before. */
function changeText(c: DashboardDTO["recentChanges"][number], tz: string): string {
  if (c.field === "lifecycle") return c.newValue === "cancelled" ? "Cancelled" : c.newValue === "removed_at_source" ? "Removed at the source" : "Restored";
  const what = c.field === "late_due_at" ? "Late deadline" : "Due date";
  const value = (v: string | null, allDay: boolean) => fmtChangeValue(c.field, v, tz, allDay, c.timezone);
  if (c.oldValue === null && c.newValue !== null) return `${what} set: ${value(c.newValue, c.newAllDay)}`;
  if (c.newValue === null) return `${what} removed`;
  // A date with no time is named by its day where the task is; a stated time where the student is.
  const before = DateTime.fromISO(c.oldValue ?? "", { zone: c.oldAllDay ? c.timezone : tz });
  const after = DateTime.fromISO(c.newValue, { zone: c.newAllDay ? c.timezone : tz });
  if (before.isValid && after.isValid && before.year === after.year && c.oldAllDay === c.newAllDay && before.toFormat("HH:mm") === after.toFormat("HH:mm")) {
    return `${what} · ${before.toFormat("LLL d")} → ${after.toFormat(c.newAllDay ? "LLL d" : "LLL d, h:mm a")}`;
  }
  return `${c.field === "late_due_at" ? "Late deadline" : "Due"} ${value(c.oldValue, c.oldAllDay)} → ${value(c.newValue, c.newAllDay)}`;
}

function SourcesHealth({ d }: { d: DashboardDTO }) {
  const { summary } = useAppData();
  const connected = d.sources.filter((s) => ["connected", "syncing", "error", "authorization_required"].includes(s.status));
  const problems = summary?.sourceProblems ?? [];
  if (!connected.length && !problems.length) return null;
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
              <Link href={`/sources#${s.kind}`} className="flex items-center gap-2 hover:underline">
                <SourceIcon source={s.kind} small />
                <StatusLine tone={s.status === "error" || s.status === "authorization_required" ? "error" : s.status === "syncing" || !s.lastSyncedAt ? "info" : "ok"}>
                  {s.name}
                  {s.status === "syncing" ? " · syncing" : s.status === "authorization_required" ? " — needs you to sign in again" : s.status === "error" ? " — couldn’t sync" : s.lastSyncedAt ? ` · synced ${relative(s.lastSyncedAt)}` : " · not synced yet"}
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
  const { data: d, error, mutate: retry } = useApi<DashboardDTO>("/api/dashboard?windows=1", { refreshInterval: 60_000 });
  const inspector = useInspector();
  const now = useNow();

  const groups = useMemo<ListGroup[]>(() => {
    if (!d) return [];
    const g: ListGroup[] = [];
    if (d.overdue.length) g.push({ key: "overdue", label: "Overdue", tone: "danger", items: d.overdue });
    const anythingElse = d.overdue.length + d.week.length > 0;
    g.push({ key: "today", label: "Today", items: d.today, dateMode: "time", emptyText: anythingElse ? "Nothing due today" : undefined });
    for (const day of groupByDay(d.week, tz, now)) g.push({ ...day, dateMode: "time" });
    g.push(...groupByWeek(d.windows ?? [], tz, now, termWeeks(term, tz)));
    if (d.needsDate.length) g.push({ key: "nodate", label: "No date yet", items: d.needsDate, collapsed: d.needsDate.length > 3 });
    if (d.completed.length) g.push({ key: "done", label: "Done recently", items: d.completed, collapsed: true });
    if (d.past.length) g.push({ key: "past", label: "Past, status unknown", items: d.past, collapsed: true, aside: "older than 2 weeks" });
    return g;
  }, [d, tz, now, term]);

  const changesByTask = new Map<string, DashboardDTO["recentChanges"]>();
  for (const change of d?.recentChanges ?? []) {
    const changes = changesByTask.get(change.taskId) ?? [];
    changes.push(change);
    changesByTask.set(change.taskId, changes);
  }

  const local = DateTime.fromMillis(now, { zone: tz });
  const weekText = d?.term ? (d.term.inFinals ? "Finals week" : d.term.week !== null ? `Week ${d.term.week}` : null) : null;
  const sub = [local.toFormat("cccc, LLLL d"), weekText].filter(Boolean).join(" · ");
  const hasSources = d?.sources.some(s => s.status === "connected" || s.status === "syncing");
  const attention = d ? d.conflicts.length + d.pendingReviewItems : 0;
  const examDays = (t: DashboardDTO["exams"][number]) => Math.round(eventDateTime(t, eventIso(t)!, tz).startOf("day").diff(local.startOf("day"), "days").days);


  return (
    <div className="mx-auto max-w-[1290px]">
      <div className="margin-grid grid grid-cols-[minmax(0,1fr)] items-start gap-x-10 gap-y-8 min-[1200px]:grid-cols-[minmax(0,1fr)_270px]">
        <div className="min-w-0">
          <PageTitle
            title="Today"
            sub={sub}
            className="mb-4"
            actions={<span data-tour="copy" className="inline-flex"><CopyForAIMenu scopes={[{ label: "Today", scope: { kind: "today" } }, { label: "Today + next 7 days", scope: { kind: "next7" } }, { label: "All open tasks", scope: { kind: "open" } }]} /></span>}
          />
          <div data-tour="add" className="mb-3">
            <QuickAdd compact />
          </div>
          {error && <LoadError error={error} retry={() => retry()} />}
          {!d && !error && <Skeleton rows={6} />}
          {d && attention > 0 && (
            <div className="mb-3 space-y-1 px-1 py-1 text-small">
              {d.conflicts.length > 0 && (
                <p>
                  <span className="font-medium text-warn">{d.conflicts.length === 1 ? "Two sources disagree" : `${d.conflicts.length} disagreements between sources`}</span>
                  <span className="text-ink-2"> — {d.conflicts.slice(0, 2).map((c) => [c.taskTitle, SOURCE_NAMES[c.sourceType ?? ""]].filter(Boolean).join(" · ")).join(", ")}. </span>
                  <button type="button" className="font-semibold text-warn underline underline-offset-2" onClick={() => inspector.open(d.conflicts[0].taskId)}>
                    Decide
                  </button>
                </p>
              )}
              {d.pendingReviewItems > 0 && (
                <Link href="/review" className="inline-flex min-h-8 items-center gap-2 rounded-control px-2 text-small font-medium text-warn hover:bg-warn-soft">
                  <span aria-hidden className="size-1.5 rounded-full bg-warn" />
                  Review {d.pendingReviewItems} imported item{d.pendingReviewItems === 1 ? "" : "s"}
                  <span aria-hidden>→</span>
                </Link>
              )}
            </div>
          )}
          {d && (
            <TaskList
              now={now}
              groups={groups}
              empty={
                <Empty action={hasSources ? undefined : <LinkButton href="/sources" variant="primary">Connect a source</LinkButton>}>
                  {hasSources ? "Nothing due this week" : "No deadlines yet"}
                </Empty>
              }
            />
          )}
        </div>

        {d && (
          <aside aria-label="In the margin" className="context-rail grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-x-6 gap-y-7 px-2 min-[1200px]:pt-2">
            {d.exams.length > 0 && <section>
              <MarginHeading>Exams ahead</MarginHeading>
                <ul className="space-y-2.5">
                  {d.exams.slice(0, 6).map((t) => {
                    const p = dueParts(t, tz, now);
                    const days = examDays(t);
                    return (
                      <li key={t.id}>
                        <button type="button" onClick={() => inspector.open(t.id)} className="group block w-full text-left">
                          <span className="flex items-baseline gap-2">
                            <span className="min-w-0 flex-1 truncate text-body text-ink group-hover:underline">{t.title}</span>
                            <span className="shrink-0 rounded bg-exam-soft px-1.5 py-0.5 text-meta font-medium text-exam tnum">{days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}</span>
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
            </section>}

            {changesByTask.size > 0 && <section>
              <MarginHeading>Recent changes</MarginHeading>
                <ul className="space-y-2.5">
                  {[...changesByTask.entries()].slice(0, 5).map(([taskId, changes]) => (
                    <li key={taskId}>
                      <button type="button" onClick={() => inspector.open(taskId, { focus: "history" })} className="group block w-full text-left">
                        <span className="block text-body font-medium text-ink group-hover:underline">{changes[0].taskTitle}</span>
                        {changes.map(change => <span key={change.id} className="mt-1 block text-meta text-warn tnum">{changeText(change, tz)}</span>)}
                      </button>
                    </li>
                  ))}
                </ul>
            </section>}

            <SourcesHealth d={d} />

            {!d.user.isDemo && d.setup.some((s) => !s.done) && (
              <details>
                <summary className="w-fit cursor-pointer text-small font-medium text-ink-2">Continue setup</summary>
                <ul className="mt-2 space-y-1.5 text-small">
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
              </details>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
