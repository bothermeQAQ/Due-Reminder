"use client";
import { useParams, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { COURSE_COLORS, COURSE_COLOR_NAMES, coursePigment } from "@/lib/course-colors";
import { eventIso, groupByWeek, isComplete, isOverdue, isStalePast, termWeeks } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { TaskDTO } from "@/lib/types";
import { Button, Dialog, Empty, Field, Input, Note, PageTitle, Segmented, Select, Skeleton, Switch, cn, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { QuickAdd } from "@/components/app/QuickAdd";
import { TaskList, type ListGroup } from "@/components/tasks/TaskList";

const OFFSETS = [
  { m: 10080, label: "1 week" },
  { m: 4320, label: "3 days" },
  { m: 1440, label: "1 day" },
  { m: 720, label: "12 h" },
  { m: 180, label: "3 h" },
  { m: 60, label: "1 h" },
];

export default function CoursePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { courses, tz, term, settings } = useAppData();
  const course = courses.find((c) => c.id === id);
  const { data, error } = useApi<TaskDTO[]>(`/api/tasks?status=all&course=${id}&sort=due_asc`);
  const now = useNow();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [mergeInto, setMergeInto] = useState("");

  const groups = useMemo<ListGroup[]>(() => {
    const list = data ?? [];
    const overdue = list.filter((t) => isOverdue(t, now));
    const upcoming = list.filter((t) => !isComplete(t) && t.lifecycle === "active" && !isOverdue(t, now) && !isStalePast(t, now));
    const past = list.filter((t) => isStalePast(t, now));
    const done = list.filter((t) => isComplete(t) || t.lifecycle !== "active");
    const g: ListGroup[] = [];
    if (overdue.length) g.push({ key: "overdue", label: "Overdue", tone: "danger", items: overdue });
    g.push(...groupByWeek(upcoming, tz, now, termWeeks(term, tz)));
    if (past.length) g.push({ key: "past", label: "Past, status unknown", items: past, collapsed: true });
    if (done.length) g.push({ key: "done", label: "Done, submitted or cancelled", items: done.sort((a, b) => (eventIso(b) ?? "").localeCompare(eventIso(a) ?? "")), collapsed: true });
    return g;
  }, [data, now, tz, term]);

  const patch = async (body: Record<string, unknown>, msg?: string) => {
    try {
      await api(`/api/courses/${id}`, { method: "PATCH", json: body });
      await refreshAll();
      if (msg) toast(msg);
    } catch (e) {
      toast.error(e);
    }
  };

  if (!course && courses.length) return <Empty>This course doesn’t exist any more.</Empty>;
  const open = (data ?? []).filter((t) => !isComplete(t) && t.lifecycle === "active").length;
  const mode = course?.reminderOffsets == null ? "default" : course.reminderOffsets.length === 0 ? "off" : "custom";

  return (
    <div className="mx-auto max-w-[800px]">
      <PageTitle
        title={
          <span className="inline-flex items-center gap-3">
            <span aria-hidden className="h-3 w-3 rounded-full" style={{ background: coursePigment(course?.color) }} />
            {course?.code ?? "…"}
          </span>
        }
        sub={[course?.name, data ? `${open} open` : null, course?.muted ? "muted" : null, course?.archived ? "archived" : null].filter(Boolean).join(" · ")}
        actions={<Button onClick={() => setSettingsOpen(true)}>Course settings</Button>}
      />
      {course?.archived && (
        <Note className="mb-6">
          This course is archived: it’s hidden from Today, Upcoming and the calendar, and sends no reminders.{" "}
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => patch({ hidden: false }, "Course restored")}>
            Restore it
          </button>
        </Note>
      )}
      {!course?.archived && <QuickAdd className="mb-6" defaultCourseId={id} />}
      {error && <p className="text-danger">{(error as Error).message}</p>}
      {!data && !error && <Skeleton rows={6} />}
      {data && <TaskList now={now} groups={groups} showCourse={false} empty={<Empty>No tasks for {course?.code} yet.</Empty>} />}

      <Dialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={`${course?.code ?? ""} settings`}
        footer={
          <Button variant="primary" onClick={() => setSettingsOpen(false)}>
            Done
          </Button>
        }
      >
        {course && (
          <div className="space-y-5">
            <Field label="Course name" hint="Shown next to the code. The code itself comes from your sources.">
              {(fid) => (
                <Input
                  id={fid}
                  value={name ?? course.name ?? ""}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => {
                    if (name !== null && name !== (course.name ?? "")) patch({ name: name.trim() || null }, "Renamed");
                    setName(null);
                  }}
                  placeholder="e.g. Tools and Techniques for Data Science"
                />
              )}
            </Field>
            <div>
              <p className="mb-1.5 text-small font-medium text-ink-2">Colour</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Course colour">
                {COURSE_COLORS.map((c, i) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={coursePigment(course.color).toLowerCase() === c.toLowerCase()}
                    aria-label={COURSE_COLOR_NAMES[i]} title={COURSE_COLOR_NAMES[i]}
                    onClick={() => patch({ color: c })}
                    className={cn("h-7 w-7 rounded-full ring-offset-2 ring-offset-surface pointer-coarse:h-9 pointer-coarse:w-9", coursePigment(course.color).toLowerCase() === c.toLowerCase() && "ring-2 ring-ink")}
                    style={{ background: c }}
                  />
                ))}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-small font-medium text-ink-2">Reminders for this course</p>
              <Segmented
                label="Reminders for this course"
                value={mode}
                onChange={(v) => patch({ reminderOffsets: v === "default" ? null : v === "off" ? [] : settings?.reminderOffsets ?? [1440, 60] })}
                options={[
                  { value: "default", label: "Your defaults" },
                  { value: "custom", label: "Custom" },
                  { value: "off", label: "Off" },
                ]}
              />
              {mode === "custom" && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {OFFSETS.map((o) => {
                    const on = course.reminderOffsets!.includes(o.m);
                    return (
                      <button
                        key={o.m}
                        type="button"
                        aria-pressed={on}
                        onClick={() => patch({ reminderOffsets: on ? course.reminderOffsets!.filter((x) => x !== o.m) : [...course.reminderOffsets!, o.m] })}
                        className={cn("h-7 rounded-control border px-2 text-small pointer-coarse:h-9", on ? "border-accent bg-accent-soft text-accent-text" : "border-line-strong text-ink-2 hover:bg-subtle")}
                      >
                        {o.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="divide-y divide-line border-y border-line">
              <Switch checked={course.muted} onChange={(v) => patch({ muted: v }, v ? "Muted — no reminders or alerts for this course" : "Unmuted")} label="Mute" description="Keep the tasks visible but send no reminders or change alerts." />
              <Switch checked={course.archived} onChange={(v) => patch({ hidden: v }, v ? "Archived" : "Restored")} label="Archive" description="For finished courses: hidden from Today, Upcoming and the calendar; no reminders. Tasks are kept." />
            </div>
            {courses.filter((x) => x.id !== course.id).length > 0 && (
              <div>
                <p className="mb-1.5 text-small font-medium text-ink-2">Merge into another course</p>
                <p className="mb-2 text-small text-ink-3">If the same course was imported twice under different names (say, Canvas’s long course code and the short code from the syllabus), move all tasks into one.</p>
                <div className="flex gap-2">
                  <Select aria-label="Merge into" value={mergeInto} onChange={(e) => setMergeInto(e.target.value)} className="flex-1">
                    <option value="">Choose a course…</option>
                    {courses
                      .filter((x) => x.id !== course.id)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.code}
                        </option>
                      ))}
                  </Select>
                  <Button
                    disabled={!mergeInto}
                    onClick={async () => {
                      try {
                        await api(`/api/courses/${course.id}/merge`, { method: "POST", json: { into: mergeInto } });
                        await refreshAll();
                        toast("Courses merged");
                        router.push(`/courses/${mergeInto}`);
                      } catch (e) {
                        toast.error(e);
                      }
                    }}
                  >
                    Merge
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
