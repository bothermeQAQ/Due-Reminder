"use client";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useApi } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import type { CourseDTO, TaskDTO } from "@/lib/types";
import { Button, Card, Empty, Input, Modal, Select, Spinner } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";
import { TaskForm } from "@/components/tasks/TaskForm";
import { TaskRow } from "@/components/tasks/TaskRow";

export default function TasksPage() {
  const tz = useTz();
  const [q, setQ] = useState("");
  const [course, setCourse] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState(() => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("status") : null) ?? "open");
  const [sort, setSort] = useState("due_asc");
  const [adding, setAdding] = useState(false);
  const qs = useMemo(() => {
    const p = new URLSearchParams({ status, sort });
    if (q.trim()) p.set("q", q.trim());
    if (course) p.set("course", course);
    if (type) p.set("type", type);
    return p.toString();
  }, [q, course, type, status, sort]);
  const { data: tasks, error } = useApi<TaskDTO[]>(`/api/tasks?${qs}`);
  const { data: courses } = useApi<CourseDTO[]>("/api/courses");
  return (
    <>
      <PageHeader
        title="All tasks"
        description="Search, filter and edit everything Due Reminder knows about. Click a task to see its sources and change history."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add task
          </Button>
        }
      />
      <Card>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input placeholder="Search title or course…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" className="min-w-[12rem] flex-1" />
          <Select value={course} onChange={(e) => setCourse(e.target.value)} aria-label="Course" className="w-auto">
            <option value="">All courses</option>
            {(courses ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.code}
              </option>
            ))}
          </Select>
          <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" className="w-auto">
            <option value="">All types</option>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="w-auto">
            <option value="open">To do</option>
            <option value="overdue">Overdue</option>
            <option value="needs_date">Needs date</option>
            <option value="done">Done / submitted</option>
            <option value="cancelled">Cancelled / removed</option>
            <option value="all">All</option>
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort" className="w-auto">
            <option value="due_asc">Due date ↑</option>
            <option value="due_desc">Due date ↓</option>
            <option value="updated">Recently updated</option>
          </Select>
        </div>
        {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
        {!tasks && !error && <Spinner />}
        {tasks && tasks.length === 0 && <Empty>No tasks match. Import something on the Import &amp; review page, connect Canvas, or add one manually.</Empty>}
        {tasks && tasks.length > 0 && (
          <>
            <p className="mb-1 text-xs text-slate-500">{tasks.length} task(s)</p>
            <ul className="divide-y divide-slate-100">
              {tasks.map((t) => (
                <TaskRow key={t.id} t={t} tz={tz} showSources />
              ))}
            </ul>
          </>
        )}
      </Card>
      <Modal open={adding} onClose={() => setAdding(false)} title="Add a task">
        <TaskForm tz={tz} onDone={() => setAdding(false)} />
      </Modal>
    </>
  );
}
