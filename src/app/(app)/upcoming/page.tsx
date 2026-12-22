"use client";
import { useMemo, useState } from "react";
import type { AIScope } from "@/lib/copy-for-ai";
import { useApi } from "@/lib/api";
import { groupByWeek, isExamLike, shownFromToday, termWeeks } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { TaskDTO } from "@/lib/types";
import { Empty, LoadError, PageTitle, Segmented, Select, Skeleton } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { QuickAdd } from "@/components/app/QuickAdd";
import { CopyForAIMenu } from "@/components/app/CopyForAI";
import { TaskList } from "@/components/tasks/TaskList";

export default function UpcomingPage() {
  const { tz, term, activeCourses } = useAppData();
  const { data, error, mutate } = useApi<TaskDTO[]>("/api/tasks?status=open&sort=due_asc");
  const now = useNow();
  const [course, setCourse] = useState("all");
  const [kind, setKind] = useState<"all" | "exams" | "work">("all");

  const groups = useMemo(() => {
    if (!data) return [];
    const list = data.filter((t) => {
      if (t.course?.archived) return false;
      if (course !== "all" && (t.course?.id ?? "none") !== course) return false;
      if (kind === "exams" && !isExamLike(t)) return false;
      if (kind === "work" && isExamLike(t)) return false;
      return shownFromToday(t, tz, now);
    });
    return groupByWeek(list, tz, now, termWeeks(term, tz)).map((g) => ({ ...g, collapsed: g.key === "nodate" }));
  }, [data, course, kind, tz, now, term]);

  const filtered = activeCourses.find((c) => c.id === course);
  const copyScopes: Array<{ label: string; scope: AIScope }> = [
    ...(filtered ? [{ label: filtered.code, scope: { kind: "course" as const, id: filtered.id } }] : []),
    { label: "Today + next 7 days", scope: { kind: "next7" } },
    { label: "All open tasks", scope: { kind: "open" } },
  ];

  return (
    <div className="mx-auto max-w-[760px]">
      <PageTitle
        title="Upcoming"
        sub={term?.name}
        actions={
          <>
            <Segmented
              size="sm"
              label="Show"
              className="grid w-full grid-cols-3 sm:inline-flex sm:w-auto"
              value={kind}
              onChange={setKind}
              options={[
                { value: "all", label: "All" },
                { value: "work", label: "Assignments" },
                { value: "exams", label: "Exams" },
              ]}
            />
            <Select aria-label="Course" className="h-7 min-w-0 flex-1 text-small sm:w-auto sm:flex-none pointer-coarse:h-9" value={course} onChange={(e) => setCourse(e.target.value)}>
              <option value="all">All courses</option>
              {activeCourses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code}
                </option>
              ))}
              <option value="none">No course</option>
            </Select>
            <CopyForAIMenu scopes={copyScopes} tasks={error ? undefined : data} />
          </>
        }
      />
      <QuickAdd className="mb-6" defaultCourseId={course !== "all" && course !== "none" ? course : undefined} />
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={8} />}
      {data && (
        <>
          <TaskList now={now} groups={groups} showCourse={course === "all"} empty={<Empty>Nothing coming up</Empty>} />
        </>
      )}
    </div>
  );
}
