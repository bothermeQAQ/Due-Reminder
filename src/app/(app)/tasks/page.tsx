"use client";
import { ListChecks, Plus, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { useApi } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import { BUCKET_LABEL, groupByBucket, isDone } from "@/lib/tasks";
import type { CourseDTO, TaskDTO } from "@/lib/types";
import { Button, Card, Chip, EmptyState, Input, ListSkeleton, Modal, Select, Tabs } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";
import { TaskForm } from "@/components/tasks/TaskForm";
import { TaskRow } from "@/components/tasks/TaskRow";

type Status = "open" | "overdue" | "needs_date" | "done" | "all";

export default function TasksPage() {
  const tz = useTz();
  const [q, setQ] = useState("");
  const [course, setCourse] = useState("");
  const [type, setType] = useState("");
  const sp = useSearchParams();
  const initial = sp.get("status");
  const [status, setStatus] = useState<Status>((["open", "overdue", "needs_date", "done", "all"].includes(initial ?? "") ? initial : "open") as Status);
  const [sort, setSort] = useState<"group" | "due_asc" | "due_desc" | "updated">("group");
  const [adding, setAdding] = useState(false);
  const [now] = useState(() => Date.now());
  // One request for everything; filtering is instant on the client.
  const { data: all, error } = useApi<TaskDTO[]>("/api/tasks?status=all");
  const { data: courses } = useApi<CourseDTO[]>("/api/courses");

  const base = useMemo(() => {
    let l = all ?? [];
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      l = l.filter((t) => t.title.toLowerCase().includes(s) || t.course?.code.toLowerCase().includes(s) || t.course?.name?.toLowerCase().includes(s));
    }
    if (course) l = l.filter((t) => t.course?.id === course);
    if (type) l = l.filter((t) => t.type === type);
    return l;
  }, [all, q, course, type]);

  const counts = useMemo(() => {
    const open = base.filter((t) => t.lifecycle === "active" && !isDone(t));
    return {
      open: open.length,
      overdue: open.filter((t) => t.dueAt && new Date(t.dueAt).getTime() < now).length,
      needs_date: open.filter((t) => !t.dueAt).length,
      done: base.filter((t) => isDone(t)).length,
      all: base.length,
    };
  }, [base, now]);

  const list = useMemo(() => {
    let l = base;
    if (status === "open") l = l.filter((t) => t.lifecycle === "active" && !isDone(t));
    else if (status === "overdue") l = l.filter((t) => t.lifecycle === "active" && !isDone(t) && t.dueAt && new Date(t.dueAt).getTime() < now);
    else if (status === "needs_date") l = l.filter((t) => t.lifecycle === "active" && !isDone(t) && !t.dueAt);
    else if (status === "done") l = l.filter((t) => isDone(t));
    const key = (t: TaskDTO) => t.dueAt ?? t.startAt ?? t.endAt ?? "9999";
    if (sort === "due_desc") return [...l].sort((a, b) => key(b).localeCompare(key(a)));
    if (sort === "updated") return [...l].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return [...l].sort((a, b) => key(a).localeCompare(key(b)));
  }, [base, status, sort, now]);

  const groups = useMemo(() => (sort === "group" ? groupByBucket(list, tz, now) : [{ bucket: "all" as const, items: list }]), [list, sort, tz, now]);

  return (
    <>
      <PageHeader
        title="All tasks"
        description="Everything Due Reminder knows about, merged across sources. Click a task for its evidence and history."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> New task
          </Button>
        }
      />
      <div className="mb-4 space-y-3">
        <Tabs<Status>
          value={status}
          onChange={setStatus}
          options={[
            { value: "open", label: "To do", count: counts.open },
            { value: "overdue", label: "Overdue", count: counts.overdue },
            { value: "needs_date", label: "Needs date", count: counts.needs_date },
            { value: "done", label: "Done", count: counts.done },
            { value: "all", label: "All", count: counts.all },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input placeholder="Search tasks or courses…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" className="w-full pl-9" />
          </div>
          <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" className="w-auto">
            <option value="">All types</option>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort" className="w-auto">
            <option value="group">Group by date</option>
            <option value="due_asc">Due date ↑</option>
            <option value="due_desc">Due date ↓</option>
            <option value="updated">Recently updated</option>
          </Select>
        </div>
        {(courses ?? []).length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <Chip active={!course} onClick={() => setCourse("")}>
              All courses
            </Chip>
            {(courses ?? []).map((c) => (
              <Chip key={c.id} active={course === c.id} onClick={() => setCourse(course === c.id ? "" : c.id)} color={c.color}>
                {c.code}
              </Chip>
            ))}
          </div>
        )}
      </div>
      <Card padded={false}>
        <div className="px-4 py-3 sm:px-5">
          {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
          {!all && !error && <ListSkeleton rows={6} />}
          {all && list.length === 0 && (
            <EmptyState
              icon={ListChecks}
              title={all.length === 0 ? "No tasks yet" : "Nothing matches"}
              description={all.length === 0 ? "Connect Canvas, import a syllabus or add a task yourself." : "Try another filter or search."}
              action={all.length === 0 ? <Button onClick={() => setAdding(true)}>Add a task</Button> : undefined}
            />
          )}
          {all &&
            list.length > 0 &&
            groups.map((g) => (
              <div key={g.bucket} className="mb-3 last:mb-0">
                {g.bucket !== "all" && (
                  <p className={`mb-0.5 mt-1 text-[12px] font-semibold ${g.bucket === "overdue" ? "text-red-600" : "text-slate-500"}`}>
                    {BUCKET_LABEL[g.bucket]} <span className="font-normal text-slate-400">· {g.items.length}</span>
                  </p>
                )}
                <ul>
                  {g.items.map((t) => (
                    <TaskRow key={t.id} t={t} tz={tz} showSources />
                  ))}
                </ul>
              </div>
            ))}
        </div>
      </Card>
      <Modal open={adding} onClose={() => setAdding(false)} title="New task">
        <TaskForm tz={tz} onDone={() => setAdding(false)} />
      </Modal>
    </>
  );
}
