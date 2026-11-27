"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DateTime } from "luxon";
import { useMemo, useState } from "react";
import { useApi } from "@/lib/api";
import { isExam } from "@/lib/format";
import type { CourseDTO, TaskDTO } from "@/lib/types";
import { Button, Card, cn, Empty, Spinner, Tabs } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";
import { TaskRow } from "@/components/tasks/TaskRow";

type View = "month" | "week" | "list";

function when(t: TaskDTO) {
  return isExam(t) ? t.startAt ?? t.dueAt : t.dueAt;
}

function Chip({ t, tz, hrefFor }: { t: TaskDTO; tz: string; hrefFor: (id: string) => string }) {
  const color = t.course?.color ?? "#64748b";
  const at = when(t);
  const time = at && !t.allDay ? DateTime.fromISO(at, { zone: tz }).toFormat("h:mma").toLowerCase() : "";
  const done = t.status === "done" || ["submitted", "graded"].includes(t.submissionStatus);
  return (
    <Link href={hrefFor(t.id)} scroll={false} className={cn("block truncate rounded px-1 py-0.5 text-[11px] leading-tight hover:opacity-80", done && "line-through opacity-50")} style={{ background: `${color}1f`, color, borderLeft: `3px solid ${color}` }} title={`${t.title}${t.course ? ` (${t.course.code})` : ""}`}>
      {time && <span className="mr-1 font-semibold">{time}</span>}
      {t.title}
    </Link>
  );
}

export default function CalendarPage() {
  const tz = useTz();
  const [view, setView] = useState<View>(() => (typeof window !== "undefined" && window.innerWidth < 640 ? "list" : "month"));
  const [cursor, setCursor] = useState(() => DateTime.now().setZone(tz));
  const path = usePathname();
  const sp = useSearchParams();
  const hrefFor = (id: string) => {
    const p = new URLSearchParams(sp.toString());
    p.set("task", id);
    return `${path}?${p}`;
  };
  const { data: tasks } = useApi<TaskDTO[]>("/api/tasks?status=all");
  const { data: courses } = useApi<CourseDTO[]>("/api/courses");
  const active = useMemo(() => (tasks ?? []).filter((t) => t.lifecycle === "active"), [tasks]);
  const byDay = useMemo(() => {
    const m = new Map<string, TaskDTO[]>();
    for (const t of active) {
      const at = when(t);
      if (!at) continue;
      const k = DateTime.fromISO(at, { zone: tz }).toISODate()!;
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    for (const list of m.values()) list.sort((a, b) => (when(a) ?? "").localeCompare(when(b) ?? ""));
    return m;
  }, [active, tz]);
  const today = DateTime.now().setZone(tz).toISODate();
  const step = (dir: number) => setCursor((c) => (view === "week" ? c.plus({ weeks: dir }) : c.plus({ months: dir })));

  const monthStart = cursor.startOf("month").startOf("week"); // Monday-start weeks
  const monthDays = Array.from({ length: 42 }, (_, i) => monthStart.plus({ days: i }));
  const weekStart = cursor.startOf("week");
  const weekDays = Array.from({ length: 7 }, (_, i) => weekStart.plus({ days: i }));
  const listItems = active.filter((t) => when(t) && DateTime.fromISO(when(t)!) >= DateTime.now().minus({ days: 7 })).sort((a, b) => when(a)!.localeCompare(when(b)!));
  const undated = active.filter((t) => !when(t));

  return (
    <>
      <PageHeader
        title="Calendar"
        description="Color-coded by course. Exams appear at their start time; items without a date are listed below."
        actions={<Tabs<View> value={view} onChange={setView} options={[{ value: "month", label: "Month" }, { value: "week", label: "Week" }, { value: "list", label: "List" }]} />}
      />
      {!tasks ? (
        <Spinner />
      ) : (
        <Card>
          {view !== "list" && (
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => step(-1)} aria-label="Previous">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button size="sm" onClick={() => setCursor(DateTime.now().setZone(tz))}>
                  Today
                </Button>
                <Button size="sm" variant="ghost" onClick={() => step(1)} aria-label="Next">
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <h2 className="text-sm font-semibold">{view === "month" ? cursor.toFormat("LLLL yyyy") : `${weekStart.toFormat("LLL d")} – ${weekStart.plus({ days: 6 }).toFormat("LLL d, yyyy")}`}</h2>
              <span className="w-24" />
            </div>
          )}
          {view === "month" && (
            <div className="overflow-x-auto">
              <div className="grid min-w-[640px] grid-cols-7 overflow-hidden rounded-lg border-l border-t border-slate-200 text-xs">
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                  <div key={d} className="border-b border-r border-slate-200 bg-slate-50 px-1.5 py-1 font-medium text-slate-600">
                    {d}
                  </div>
                ))}
                {monthDays.map((d) => {
                  const k = d.toISODate()!;
                  const items = byDay.get(k) ?? [];
                  return (
                    <div key={k} className={cn("min-h-24 border-b border-r border-slate-200 p-1", d.month !== cursor.month && "bg-slate-50/60 text-slate-400")}>
                      <div className="mb-0.5 flex justify-end">
                        <span className={cn("grid h-5 min-w-5 place-items-center rounded-full px-1 text-[11px]", k === today ? "bg-brand-600 font-semibold text-white" : "text-slate-500")}>{d.day}</span>
                      </div>
                      <div className="space-y-0.5">
                        {items.slice(0, 4).map((t) => (
                          <Chip key={t.id} t={t} tz={tz} hrefFor={hrefFor} />
                        ))}
                        {items.length > 4 && <div className="text-[11px] text-slate-500">+{items.length - 4} more</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {view === "week" && (
            <div className="grid gap-2 sm:grid-cols-7">
              {weekDays.map((d) => {
                const k = d.toISODate()!;
                const items = byDay.get(k) ?? [];
                return (
                  <div key={k} className={cn("min-h-40 rounded-xl border border-slate-200 bg-white p-2", k === today && "border-brand-300 bg-brand-50/40")}>
                    <div className="mb-1 text-xs font-medium text-slate-600">{d.toFormat("ccc d")}</div>
                    <div className="space-y-1">
                      {items.length === 0 && <div className="text-[11px] text-slate-400">—</div>}
                      {items.map((t) => (
                        <Chip key={t.id} t={t} tz={tz} hrefFor={hrefFor} />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {view === "list" &&
            (listItems.length === 0 ? (
              <Empty>No dated items from the past week onward.</Empty>
            ) : (
              <div className="space-y-4">
                {[...new Set(listItems.map((t) => DateTime.fromISO(when(t)!, { zone: tz }).toISODate()!))].map((day) => (
                  <div key={day}>
                    <h3 className={cn("text-xs font-semibold uppercase tracking-wide text-slate-500", day === today && "text-brand-700")}>{DateTime.fromISO(day, { zone: tz }).toFormat("cccc, LLL d")}</h3>
                    <ul className="divide-y divide-slate-100">
                      {listItems
                        .filter((t) => DateTime.fromISO(when(t)!, { zone: tz }).toISODate() === day)
                        .map((t) => (
                          <TaskRow key={t.id} t={t} tz={tz} />
                        ))}
                    </ul>
                  </div>
                ))}
              </div>
            ))}
          {(courses ?? []).length > 0 && (
            <div className="mt-4 flex flex-wrap gap-3 border-t border-slate-100 pt-3 text-xs">
              {(courses ?? []).map((c) => (
                <span key={c.id} className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.color }} /> {c.code}
                </span>
              ))}
            </div>
          )}
        </Card>
      )}
      {undated.length > 0 && (
        <Card title={`Not on the calendar yet (${undated.length})`} subtitle="These have no specific date (Week N, finals week, TBD)." className="mt-4">
          <ul className="divide-y divide-slate-100">
            {undated.map((t) => (
              <TaskRow key={t.id} t={t} tz={tz} />
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
