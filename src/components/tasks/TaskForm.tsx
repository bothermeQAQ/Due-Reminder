"use client";
import { useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { isoToLocalInput, localInputToIso, TYPE_LABELS } from "@/lib/format";
import type { CourseDTO, TaskDTO, TaskType } from "@/lib/types";
import { Button, ErrorText, Input, Label, Select, Textarea, Toggle } from "@/components/ui";

export function TaskForm({ task, tz, onDone }: { task?: TaskDTO; tz: string; onDone: (id?: string) => void }) {
  const { data: courses } = useApi<CourseDTO[]>("/api/courses");
  const [title, setTitle] = useState(task?.title ?? "");
  const [type, setType] = useState<TaskType>(task?.type ?? "assignment");
  const [courseId, setCourseId] = useState(task?.course?.id ?? "");
  const [due, setDue] = useState(isoToLocalInput(task?.dueAt, tz));
  const [late, setLate] = useState(isoToLocalInput(task?.lateDueAt, tz));
  const [start, setStart] = useState(isoToLocalInput(task?.startAt, tz));
  const [allDay, setAllDay] = useState(task?.allDay ?? false);
  const [url, setUrl] = useState(task?.url ?? "");
  const [desc, setDesc] = useState(task?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = {
        title,
        type,
        courseId: courseId || null,
        dueAt: localInputToIso(due, tz),
        lateDueAt: localInputToIso(late, tz),
        startAt: localInputToIso(start, tz),
        allDay,
        url: url || null,
        description: desc || null,
      };
      if (task) {
        await api(`/api/tasks/${task.id}`, { method: "PATCH", json: body });
        onDone(task.id);
      } else {
        const r = await api<{ id: string }>("/api/tasks", { method: "POST", json: body });
        onDone(r.id);
      }
      await refreshAll();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div>
        <Label htmlFor="tf-title">Title</Label>
        <Input id="tf-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={300} placeholder="e.g. Homework 4" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="tf-type">Type</Label>
          <Select id="tf-type" value={type} onChange={(e) => setType(e.target.value as TaskType)}>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="tf-course">Course</Label>
          <Select id="tf-course" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">No course</option>
            {(courses ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.code}
                {c.name ? ` — ${c.name}` : ""}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="tf-due" hint={`(${tz})`}>
            Due
          </Label>
          <Input id="tf-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="tf-late">Late deadline</Label>
          <Input id="tf-late" type="datetime-local" value={late} onChange={(e) => setLate(e.target.value)} />
        </div>
        {["exam", "midterm", "final", "quiz", "presentation"].includes(type) && (
          <div>
            <Label htmlFor="tf-start">Starts</Label>
            <Input id="tf-start" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
        )}
      </div>
      <Toggle checked={allDay} onChange={setAllDay} label="Time not specified (all day)" />
      <div>
        <Label htmlFor="tf-url">Link</Label>
        <Input id="tf-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
      </div>
      <div>
        <Label htmlFor="tf-desc">Notes</Label>
        <Textarea id="tf-desc" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={5000} />
      </div>
      {task && due !== isoToLocalInput(task.dueAt, tz) && <p className="text-xs text-slate-500">Changing the due date locks it: later automatic updates will ask you first.</p>}
      <ErrorText error={err} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          {task ? "Save changes" : "Add task"}
        </Button>
      </div>
    </form>
  );
}
