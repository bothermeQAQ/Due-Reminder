"use client";
import { DateTime } from "luxon";
import { useMemo, useState } from "react";
import { useApi } from "@/lib/api";
import { eventIso, groupByWeek, isExamLike, termWeeks } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { TaskDTO } from "@/lib/types";
import { Empty, PageTitle, Segmented, Select, Skeleton } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { QuickAdd } from "@/components/app/QuickAdd";
import { TaskList } from "@/components/tasks/TaskList";

export default function UpcomingPage() {
  const { tz, term, activeCourses } = useAppData();
  const { data, error } = useApi<TaskDTO[]>("/api/tasks?status=open&sort=due_asc");
  const now = useNow();
  const [course, setCourse] = useState("all");
  const [kind, setKind] = useState<"all" | "exams" | "work">("all");

  const groups = useMemo(() => {
    if (!data) return [];
    const sod = DateTime.fromMillis(now, { zone: tz }).startOf("day").toISO()!;
    const list = data.filter((t) => {
      if (t.course?.archived) return false;
      if (course !== "all" && (t.course?.id ?? "none") !== course) return false;
      if (kind === "exams" && !isExamLike(t)) return false;
      if (kind === "work" && isExamLike(t)) return false;
      const at = eventIso(t);
      return at === null ? true : DateTime.fromISO(at).toISO()! >= sod;
    });
    return groupByWeek(list, tz, now, termWeeks(term, tz)).map((g) => ({ ...g, collapsed: g.key === "nodate" }));
  }, [data, course, kind, tz, now, term]);

  const count = groups.reduce((n, g) => n + (g.key === "nodate" ? 0 : g.items.length), 0);
  return (
    <div className="mx-auto max-w-[760px]">
      <PageTitle
        title="Upcoming"
        sub={term ? `${term.name} · by academic week` : "By week — add your term in Settings to see academic weeks"}
        actions={
          <>
            <Segmented
              size="sm"
              label="Show"
              value={kind}
              onChange={setKind}
              options={[
                { value: "all", label: "All" },
                { value: "work", label: "Assignments" },
                { value: "exams", label: "Exams" },
              ]}
            />
            <Select aria-label="Course" className="h-7 w-auto text-small" value={course} onChange={(e) => setCourse(e.target.value)}>
              <option value="all">All courses</option>
              {activeCourses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code}
                </option>
              ))}
              <option value="none">No course</option>
            </Select>
          </>
        }
      />
      <QuickAdd className="mb-6" defaultCourseId={course !== "all" && course !== "none" ? course : undefined} />
      {error && <p className="text-danger">{(error as Error).message}</p>}
      {!data && !error && <Skeleton rows={8} />}
      {data && (
        <>
          <TaskList now={now} groups={groups} showCourse={course === "all"} empty={<Empty>Nothing coming up{course !== "all" ? " for this course" : ""}.</Empty>} />
          {count > 0 && <p className="mt-6 text-meta text-ink-3 tnum">{count} upcoming · overdue items are on Today</p>}
        </>
      )}
    </div>
  );
}
