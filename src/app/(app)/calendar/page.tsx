"use client";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DateTime } from "luxon";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { coursePigment, courseSurface } from "@/lib/course-colors";
import { useApi } from "@/lib/api";
import { academicWeek, eventDateTime, eventIso, groupByWeek, windowStartIso, groupByDay, isComplete, isExamLike, termWeeks, tone } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { TaskDTO } from "@/lib/types";
import { Button, IconButton, LoadError, PageTitle, Segmented, Skeleton, cn } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useInspector } from "@/components/app/Inspector";
import { CopyForAIMenu } from "@/components/app/CopyForAI";
import { TaskList } from "@/components/tasks/TaskList";

type View = "month" | "week" | "agenda";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function itemClass(t: TaskDTO, now: number) {
  const tn = tone(t, now);
  if (tn === "done" || tn === "inactive") return "text-ink-3 line-through decoration-ink-3/40";
  if (tn === "overdue") return "text-danger";
  if (tn === "exam") return "bg-exam-soft text-exam font-medium";
  return "text-ink";
}

function courseStyle(t: TaskDTO): CSSProperties {
  const pigment = coursePigment(t.course?.color);
  return { "--event-pigment": pigment, "--event-surface": courseSurface(pigment) } as CSSProperties;
}

function dotColor(t: TaskDTO, now: number) {
  const tn = tone(t, now);
  if (tn === "overdue") return "var(--danger)";
  if (tn === "exam") return "var(--exam)";
  if (tn === "done" || tn === "past" || tn === "inactive") return "var(--line-strong)";
  return coursePigment(t.course?.color);
}

/** Day marker: exams are small diamonds, so a blue course colour is never mistaken for an exam. */
function Marker({ t, now }: { t: TaskDTO; now: number }) {
  const exam = tone(t, now) === "exam";
  return <span className={exam ? "h-[5px] w-[5px] rotate-45" : "h-[5px] w-[5px] rounded-full"} style={{ background: dotColor(t, now) }} />;
}

function timeLabel(t: TaskDTO, tz: string) {
  const at = eventIso(t);
  if (!at || t.allDay) return "";
  const d = DateTime.fromISO(at, { zone: tz });
  // 11:59 PM is the default deadline; leaving it out keeps month cells readable (full time on hover/inspector).
  if (d.hour === 23 && d.minute === 59) return "";
  return d.toFormat(d.minute ? "h:mma" : "ha").toLowerCase().replace("m", "");
}

export default function CalendarPage() {
  const { tz, term } = useAppData();
  const inspector = useInspector();
  const now = useNow();
  const today = DateTime.fromMillis(now, { zone: tz }).startOf("day");
  const [view, setView] = useState<View>("month");
  const [cursor, setCursor] = useState<string>(() => DateTime.now().setZone(tz).toISODate()!);
  const [selected, setSelected] = useState<string>(cursor);
  const c = DateTime.fromISO(cursor, { zone: tz });
  const weeks = termWeeks(term, tz);

  const range = useMemo(() => {
    if (view === "month") {
      const start = c.startOf("month").startOf("week");
      const end = c.endOf("month").endOf("week");
      return { start, end };
    }
    if (view === "week") return { start: c.startOf("week"), end: c.endOf("week") };
    return { start: c.startOf("day"), end: c.plus({ weeks: 6 }).endOf("day") };
  }, [view, c]);

  const { data, error, mutate } = useApi<TaskDTO[]>(`/api/tasks?status=all&sort=due_asc&from=${encodeURIComponent(range.start.minus({ days: 1 }).toUTC().toISO()!)}&to=${encodeURIComponent(range.end.plus({ days: 1 }).toUTC().toISO()!)}`);

  const byDay = useMemo(() => {
    const m = new Map<string, TaskDTO[]>();
    for (const t of data ?? []) {
      if (t.lifecycle !== "active" || t.course?.archived) continue;
      const at = eventIso(t);
      if (!at) continue;
      const k = eventDateTime(t, at, tz).toISODate()!;
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    for (const list of m.values()) list.sort((a, b) => Number(isExamLike(b)) - Number(isExamLike(a)) || (eventIso(a) ?? "").localeCompare(eventIso(b) ?? ""));
    return m;
  }, [data, tz]);

  const shift = (dir: number) => {
    const n = view === "month" ? c.plus({ months: dir }).startOf("month") : view === "week" ? c.plus({ weeks: dir }) : c.plus({ weeks: dir * 2 });
    setCursor(n.toISODate()!);
    setSelected(n.toISODate()!);
  };
  const changeView = (next: View) => {
    setCursor(selected);
    setView(next);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || document.querySelector('[aria-modal="true"]') || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowLeft") shift(-1);
      else if (e.key === "ArrowRight") shift(1);
      else if (e.key === "t") {
        setCursor(DateTime.now().setZone(tz).toISODate()!);
        setSelected(DateTime.now().setZone(tz).toISODate()!);
      } else if (e.key === "m") changeView("month");
      else if (e.key === "w") changeView("week");
      else if (e.key === "a") changeView("agenda");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Copy for AI covers the days the page is about: a month's own days, not the grid's neighbours.
  const [first, last] = view === "month" ? [c.startOf("month"), c.endOf("month")] : [range.start, range.end];
  const shownDays = first.year !== last.year ? `${first.toFormat("LLL d, yyyy")} – ${last.toFormat("LLL d, yyyy")}` : `${first.toFormat("LLL d")} – ${last.toFormat(last.month === first.month ? "d" : "LLL d")}`;
  const title = view === "month" ? c.toFormat("LLLL yyyy") : view === "week" ? `${range.start.toFormat("LLL d")} – ${range.end.toFormat(range.end.month === range.start.month ? "d, yyyy" : "LLL d, yyyy")}` : `From ${c.toFormat("LLL d")}`;
  const aw = academicWeek(view === "month" ? c.startOf("month") : c, weeks);
  const windows = (data ?? []).filter((t) => t.lifecycle === "active" && !t.course?.archived && windowStartIso(t)
    && eventDateTime(t, t.startAt!, tz) <= range.end && eventDateTime(t, t.endAt!, tz) >= range.start);
  const windowGroups = groupByWeek(windows, tz, now, weeks);
  const windowList = windowGroups.length > 0 && <TaskList groups={windowGroups} primary={false} now={now} />;
  const selectedItems = byDay.get(selected) ?? [];
  const selDate = DateTime.fromISO(selected, { zone: tz });

  const days: DateTime[] = [];
  for (let d = range.start; d <= range.end && view !== "agenda"; d = d.plus({ days: 1 })) days.push(d);
  const rows: DateTime[][] = [];
  for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7));

  const DayAgenda = (
    <div className="mt-4 xl:mt-0" id="day-agenda" role="region" aria-labelledby="day-agenda-title" tabIndex={-1}>
      <h2 id="day-agenda-title" aria-live="polite" className="mb-1 border-b border-line pb-1.5 text-small font-semibold text-ink">
        {selDate.hasSame(today, "day") ? "Today" : selDate.toFormat("cccc")}
        <span className="font-normal text-ink-3"> · {selDate.toFormat("LLL d")}</span>
        {academicWeek(selDate, weeks) && <span className="font-normal text-ink-3"> · {academicWeek(selDate, weeks)!.label}</span>}
      </h2>
      {selectedItems.length === 0 ? <p className="py-3 text-small text-ink-3">Nothing due</p> : <TaskList primary bare now={now} groups={[{ key: "day", label: "", items: selectedItems, dateMode: "time" as const }]} />}
    </div>
  );

  return (
    <div className="mx-auto max-w-[1180px]">
      <PageTitle
        title={title}
        sub={[view === "month" ? null : aw?.label, term?.name].filter(Boolean).join(" · ") || "Calendar"}
        actions={
          <>
            <Segmented
              size="sm"
              label="View"
              value={view}
              onChange={changeView}
              options={[
                { value: "month", label: "Month" },
                { value: "week", label: "Week" },
                { value: "agenda", label: "Agenda" },
              ]}
            />
            <div className="flex items-center">
              <IconButton label="Previous (←)" onClick={() => shift(-1)}>
                <ChevronLeft className="h-4 w-4" />
              </IconButton>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setCursor(today.toISODate()!);
                  setSelected(today.toISODate()!);
                }}
              >
                Today
              </Button>
              <IconButton label="Next (→)" onClick={() => shift(1)}>
                <ChevronRight className="h-4 w-4" />
              </IconButton>
            </div>
            <CopyForAIMenu
              scopes={[
                { label: shownDays, scope: { kind: "range", from: first.toISODate()!, to: last.toISODate()! } },
                { label: "Today + next 7 days", scope: { kind: "next7" } },
                { label: "All open tasks", scope: { kind: "open" } },
              ]}
            />
          </>
        }
      />
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={6} />}

      {data && view === "month" && (
        <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_300px] xl:gap-8">
          {/* The day panel sits beside the grid only where day columns stay wide enough for titles. */}
          <div>
            {/* Weekday header */}
            <div className="grid grid-cols-7 md:grid-cols-[36px_repeat(7,minmax(0,1fr))]">
              <div className="hidden pb-1.5 text-center text-meta text-ink-3 md:block">{term && "Wk"}</div>
              {WEEKDAYS.map((w) => (
                <div key={w} className="pb-1.5 text-center text-meta font-medium text-ink-3 md:text-left md:pl-2">
                  <span className="md:hidden">{w[0]}</span>
                  <span className="hidden md:inline">{w}</span>
                </div>
              ))}
            </div>
            <div>
              {rows.map((row) => {
                const wk = academicWeek(row[0], weeks) ?? academicWeek(row[3], weeks);
                return (
                  <div key={row[0].toISODate()} className="grid grid-cols-7 md:grid-cols-[36px_repeat(7,minmax(0,1fr))] md:border-t md:border-line">
                    {/* The margin: academic week */}
                    <div className="hidden pt-2 text-center text-meta text-ink-3 tnum md:block" title={wk?.label}>
                      {wk ? (wk.index === 100 ? "F" : wk.index) : ""}
                    </div>
                    {row.map((d) => {
                      const k = d.toISODate()!;
                      const items = byDay.get(k) ?? [];
                      const inMonth = d.month === c.month;
                      const isToday = d.hasSame(today, "day");
                      const isSel = k === selected;
                      return (
                        <div
                          key={k}
                          className={cn(
                            "focus-inset relative min-w-0 cursor-default rounded-lg text-left md:rounded-none md:min-h-[112px]",
                            "h-[52px] md:h-auto",
                            !inMonth && "md:bg-sidebar/60",
                            isSel && "bg-accent-soft",
                          )}
                        >
                          <button type="button" className="focus-inset block h-full w-full rounded-[inherit] before:absolute before:inset-0 hover:before:bg-ink/[.03] md:h-auto"
                            aria-label={`${d.toFormat("cccc LLLL d")}: ${items.length} item${items.length === 1 ? "" : "s"}`}
                            aria-pressed={isSel} aria-current={isToday ? "date" : undefined} aria-controls="day-agenda"
                            onClick={() => setSelected(k)}>
                            <span className="pointer-events-none relative flex justify-center pt-1.5 md:justify-start md:pl-2">
                              <span
                                className={cn(
                                  "grid h-6 min-w-6 place-items-center rounded-full px-1 text-small tnum",
                                  isToday ? "bg-exam font-semibold text-canvas" : isSel ? "font-semibold text-accent-text ring-1 ring-accent-text" : inMonth ? "text-ink" : "text-ink-3",
                                )}
                              >
                                {d.day}
                              </span>
                            </span>
                            {/* Mobile: up to three dots */}
                            <span className="pointer-events-none relative mt-1 flex h-3 items-center justify-center gap-[3px] md:hidden" aria-hidden>
                              {items.slice(0, 3).map((t) => (
                                <Marker key={t.id} t={t} now={now} />
                              ))}
                              {items.length > 3 && <span className="text-[10px] text-ink-2">+{items.length - 3}</span>}
                            </span>
                          </button>
                          {/* Desktop: up to three lines */}
                          <ul className="pointer-events-none relative hidden space-y-1 px-1 pb-1.5 pt-1 md:block">
                            {items.slice(0, 3).map((t) => (
                              <li key={t.id}>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelected(k);
                                    inspector.open(t.id);
                                  }}
                                  title={`${t.title}${timeLabel(t, tz) ? " · " + timeLabel(t, tz) : ""}`}
                                  style={courseStyle(t)}
                                  className={cn("calendar-event pointer-events-auto w-full rounded px-1.5 py-1 text-left text-meta leading-tight", itemClass(t, now))}
                                >
                                  <span className="line-clamp-2 break-words">{t.title}</span>
                                </button>
                              </li>
                            ))}
                            {items.length > 3 && <li>
                              <button type="button" className="pointer-events-auto rounded px-1.5 py-0.5 text-meta text-accent-text hover:underline"
                                aria-label={`Show all ${items.length} deadlines for ${d.toFormat("LLLL d")}`} aria-controls="day-agenda"
                                onClick={() => { setSelected(k); document.getElementById("day-agenda")?.focus(); }}>
                                +{items.length - 3} more
                              </button>
                            </li>}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            <details className="mt-2 text-meta text-ink-3">
              <summary className="w-fit cursor-pointer py-1">Calendar key</summary>
              <p className="mt-1">Event tints follow course colors. Violet marks exams. Rose marks overdue tasks. On phones, diamonds mark exams. {term && "Wk shows the academic week. F marks finals."}</p>
            </details>
          </div>
          {DayAgenda}
        </div>
      )}

      {view === "week" && windowList}
      {data && view === "week" && (
        <>
          {/* Desktop: seven columns of due items (deadlines are points in time, not blocks). */}
          <div className="hidden grid-cols-7 gap-1 border-t border-line md:grid">
            {days.map((d) => {
              const k = d.toISODate()!;
              const items = byDay.get(k) ?? [];
              const isToday = d.hasSame(today, "day");
              return (
                <div key={k} className="min-h-[360px] min-w-0 border-b border-line">
                  <div className={cn("border-b border-line px-2 py-2", isToday && "bg-accent-soft")}>
                    <p className={cn("text-meta font-medium", isToday ? "text-accent-text" : "text-ink-3")}>{d.toFormat("ccc")}</p>
                    <p className={cn("text-section font-semibold tnum", isToday ? "text-accent-text" : "text-ink")}>{d.day}</p>
                  </div>
                  <ul className="space-y-1 p-1.5">
                    {items.map((t) => (
                      <li key={t.id}>
                        <button type="button" onClick={() => inspector.open(t.id)} style={courseStyle(t)} className="calendar-event block w-full rounded-control px-2 py-1.5 text-left">
                          <span className={cn("block text-meta tnum", tone(t, now) === "exam" ? "text-exam" : tone(t, now) === "overdue" ? "text-danger" : "text-ink-3")}>{t.allDay ? "no time" : timeLabel(t, tz) || "11:59 PM"}</span>
                          <span className={cn("line-clamp-2 text-small", isComplete(t) ? "text-ink-3 line-through" : "text-ink")}>{t.title}</span>
                          <span className="mt-0.5 flex items-center gap-1 text-meta text-ink-3">
                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: coursePigment(t.course?.color) }} aria-hidden />
                            {t.course?.code ?? "—"}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
          {/* Mobile: a day strip and the selected day's list. */}
          <div className="md:hidden">
            <div className="grid grid-cols-7 gap-1">
              {days.map((d) => {
                const k = d.toISODate()!;
                const items = byDay.get(k) ?? [];
                const isSel = k === selected;
                const isToday = d.hasSame(today, "day");
                return (
                  <button key={k} type="button" aria-label={`${d.toFormat("cccc LLLL d")}: ${items.length} items`} aria-current={isToday ? "date" : undefined} aria-controls="day-agenda" aria-pressed={isSel} onClick={() => setSelected(k)} className={cn("flex h-[60px] flex-col items-center justify-center rounded-control", isSel ? "bg-accent-soft" : "")}>
                    <span className="text-meta text-ink-3">{d.toFormat("ccccc")}</span>
                    <span className={cn("grid h-7 w-7 place-items-center rounded-full text-body tnum", isToday ? "bg-exam font-semibold text-canvas" : "text-ink")}>{d.day}</span>
                    <span className="flex h-3 items-center gap-[2px]" aria-hidden>
                      {items.slice(0, 3).map((t) => (
                        <Marker key={t.id} t={t} now={now} />
                      ))}
                      {items.length > 3 && <span className="text-[10px] text-ink-2">+{items.length - 3}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
            {DayAgenda}
          </div>
        </>
      )}

      {view === "month" && windowList}
      {data && view === "agenda" && (
        <div className="max-w-[760px]">
          <TaskList now={now} groups={[...groupByDay([...byDay.entries()].filter(([day]) => day >= range.start.toISODate()! && day <= range.end.toISODate()!).flatMap(([, items]) => items), tz, now).map((g) => ({ ...g, dateMode: "time" as const })), ...windowGroups]} />
        </div>
      )}
    </div>
  );
}
