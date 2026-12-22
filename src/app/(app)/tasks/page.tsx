"use client";
import { Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { useApi } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import { DateTime } from "luxon";
import { groupByCourse, sortByTime, termWeeks, groupByWeek, isStalePast } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { TaskDTO, TaskType } from "@/lib/types";
import { Empty, LoadError, PageTitle, Segmented, Select, Skeleton } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { QuickAdd } from "@/components/app/QuickAdd";
import { TaskList, type ListGroup } from "@/components/tasks/TaskList";

const STATUSES = [
  { value: "open", label: "Open" },
  { value: "overdue", label: "Overdue" },
  { value: "done", label: "Done" },
  { value: "needs_date", label: "No date" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "Everything" },
] as const;
type Status = (typeof STATUSES)[number]["value"];

function TasksInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { tz, term, courses } = useAppData();
  const now = useNow();
  const status = (STATUSES.find((s) => s.value === sp.get("status"))?.value ?? "open") as Status;
  const [course, setCourse] = useState("all");
  const [type, setType] = useState<"all" | TaskType>("all");
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<"week" | "course" | "none">("week");
  const { data, error, mutate } = useApi<TaskDTO[]>(`/api/tasks?status=${status}&sort=${status === "done" ? "due_desc" : "due_asc"}`);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return (data ?? []).filter(
      (t) =>
        (course === "all" || (t.course?.id ?? "none") === course) &&
        (type === "all" || t.type === type) &&
        (!query || t.title.toLowerCase().includes(query) || t.course?.code.toLowerCase().includes(query) || t.course?.name?.toLowerCase().includes(query)),
    );
  }, [data, course, type, q]);

  const groups = useMemo<ListGroup[]>(() => {
    if (group === "course") return groupByCourse(filtered);
    if (group === "none") return [{ key: "all", label: status === "done" ? "Completed" : "Tasks", items: status === "done" ? filtered : sortByTime(filtered) }];
    if (status === "done") {
      // Completion history: grouped by the day it was completed (or reported submitted).
      const byDay = new Map<string, TaskDTO[]>();
      for (const t of [...filtered].sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))) {
        const k = DateTime.fromISO(t.completedAt ?? t.updatedAt, { zone: tz }).toISODate()!;
        byDay.set(k, [...(byDay.get(k) ?? []), t]);
      }
      const today = DateTime.fromMillis(now, { zone: tz }).toISODate();
      return [...byDay.entries()].map(([k, items]) => {
        const d = DateTime.fromISO(k, { zone: tz });
        return { key: k, label: k === today ? "Completed today" : `Completed ${d.toFormat("ccc LLL d")}`, items };
      });
    }
    if (status !== "open") return groupByWeek(filtered, tz, now, termWeeks(term, tz));
    // As on Today: open items long past start folded at the end, so the list starts near this week.
    const past = filtered.filter((t) => isStalePast(t, now));
    const weeks: ListGroup[] = groupByWeek(filtered.filter((t) => !isStalePast(t, now)), tz, now, termWeeks(term, tz));
    return past.length ? [...weeks, { key: "past", label: "Past, status unknown", items: past, collapsed: true, aside: "older than 2 weeks" }] : weeks;
  }, [filtered, group, status, tz, now, term]);

  const setStatus = (s: Status) => {
    const p = new URLSearchParams(sp);
    p.set("status", s);
    p.delete("task");
    router.replace(`/tasks?${p}`, { scroll: false });
  };

  return (
    <div className="mx-auto max-w-[860px]">
      <PageTitle title="All tasks" sub={data ? `${filtered.length} ${filtered.length === 1 ? "task" : "tasks"}${filtered.length !== data.length ? ` of ${data.length}` : ""}` : " "} />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-auto">
          <Segmented label="Status" className="grid w-full grid-cols-3 sm:inline-flex sm:w-auto" value={status} onChange={setStatus} options={STATUSES.map((s) => ({ value: s.value, label: s.label }))} />
        </div>
        <label className="flex h-8 min-w-0 basis-full items-center gap-2 rounded-control border border-line-strong bg-surface px-2.5 focus-within:border-accent sm:max-w-[240px] sm:flex-1 sm:basis-0 pointer-coarse:h-10">
          <Search className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" aria-label="Filter tasks" className="min-w-0 flex-1 bg-transparent text-body text-ink placeholder:text-ink-3 focus:outline-none" />
        </label>
        <Select aria-label="Course" className="min-w-0 flex-1 basis-[calc(50%-4px)] sm:w-auto sm:flex-none sm:basis-auto" value={course} onChange={(e) => setCourse(e.target.value)}>
          <option value="all">All courses</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.code}
              {c.archived ? " (archived)" : ""}
            </option>
          ))}
          <option value="none">No course</option>
        </Select>
        <Select aria-label="Type" className="min-w-0 flex-1 basis-[calc(50%-4px)] sm:w-auto sm:flex-none sm:basis-auto" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          <option value="all">All types</option>
          {Object.entries(TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Select aria-label="Group by" className="min-w-0 flex-1 sm:w-auto sm:flex-none" value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>
          <option value="week">Group by {status === "done" ? "day" : "week"}</option>
          <option value="course">Group by course</option>
          <option value="none">No grouping</option>
        </Select>
      </div>
      {status === "open" && <QuickAdd className="mb-6" defaultCourseId={course !== "all" && course !== "none" ? course : undefined} />}
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={8} />}
      {data && <TaskList now={now} groups={groups} showCourse={group !== "course"} empty={<Empty>{q || course !== "all" || type !== "all" ? "No results" : status === "done" ? "Nothing completed" : "No tasks"}</Empty>} />}
    </div>
  );
}

export default function TasksPage() {
  return (
    <TasksInner />
  );
}
