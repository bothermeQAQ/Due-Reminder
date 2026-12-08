"use client";
import { useState } from "react";
import { AgendaIcon } from "@/components/ui/AgendaIcon";
import { CheckCircle } from "@/components/tasks/CheckCircle";
import { ChangeLine, TaskLine } from "@/components/tasks/TaskLine";
import { CourseDot } from "@/components/ui/Misc";
import { LogoMark } from "@/components/ui/Logo";
import { COURSE_COLORS } from "@/lib/course-colors";
import { SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import type { TaskType } from "@/lib/types";

const samples = [
  { code: "MGT 71", title: "Problem Set 5", type: "homework", due: "5:00 PM", group: "Due today", sources: ["email_text", "canvas_ics"], quote: "You have one more day for Problem Set 5. Please submit it by Wednesday, December 2 at 5 PM." },
  { code: "DSC 180A", title: "Quarter 1 project report", type: "project", due: "11:59 PM", group: "Due today", sources: ["github"], quote: "Submit the quarter report in your project repository by December 2, 11:59 PM." },
  { code: "SIO 15", title: "Homework 10", type: "homework", due: "Thu, Dec 3 · 5 PM", group: "Later this week", sources: ["canvas_ics"], quote: "Homework 10 is due Thursday, December 3 at 5 PM." },
  { code: "COGS 118", title: "Midterm exam", type: "midterm", due: "Fri, Dec 4 · 10 AM", group: "Later this week", sources: ["syllabus_pdf"], quote: "Midterm examination: Friday, December 4, 10 AM in the regular lecture room." },
  { code: "MUS 111", title: "Reading response", type: "reading", due: "9:00 AM", group: "Due today", sources: ["web"], quote: "Post your response to the listening journal by Wednesday, December 2 at 9 AM." },
] satisfies Array<{ code: string; title: string; type: TaskType; due: string; group: string; sources: string[]; quote: string }>;

export function SampleAgenda() {
  const [view, setView] = useState("Today");
  const [done, setDone] = useState<string[]>(["MUS 111"]);
  const [opened, setOpened] = useState<string | null>(null);
  const groups = view === "All tasks" ? ["Open", "Done recently"] : ["Due today", "Later this week", "Done recently"];
  const views = [{ name: "Today", destination: "today" }, { name: "Upcoming", destination: "upcoming" }, { name: "All tasks", destination: "tasks" }] as const;
  return (
    <section className="sample-workspace" id="agenda" aria-label="Interactive sample workspace">
      <div className="sample-bar"><span className="inline-flex items-center gap-2 font-semibold"><LogoMark size={20} />Due Reminder</span><span>Sample semester</span></div>
      <div className="sample-columns">
        <div className="sample-sidebar">
          <div role="group" aria-label="Preview views" className="preview-views">
            {views.map(({ name, destination }) => <button key={name} data-destination={destination} aria-pressed={view === name} onClick={() => { setView(name); setOpened(null); }}><AgendaIcon destination={destination} className="nav-glyph" />{name}</button>)}
          </div>
          <div className="preview-courses">
            <p className="mb-2 text-meta font-medium text-ink-3">Courses</p>
            {samples.map((t,i) => <div key={t.code} className="flex items-center gap-2.5 py-1.5 text-small text-ink-2"><CourseDot color={COURSE_COLORS[i]} />{t.code}</div>)}
          </div>
        </div>
        <div className="sample-main">
          <header className="mb-5"><h2 className="workspace-title">{view}</h2><p className="mt-1 text-small text-ink-3">Wednesday, December 2 · Week 10</p></header>
          {groups.map(group => {
            const items = samples.filter(t => (done.includes(t.code) ? "Done recently" : view === "All tasks" ? "Open" : t.group) === group && (view !== "Upcoming" || group === "Later this week"));
            if (!items.length) return null;
            return <section key={group} aria-label={group} className="sample-group">
              <h3>{group}<span>{items.length}</span></h3>
              <ul>{items.map(t => {
                const complete = done.includes(t.code);
                return <li key={t.code} className="task-row relative flex items-start gap-3 rounded-md px-2 py-2.5">
                  <CheckCircle task={{ title: t.title, status: complete ? "done" : "open", submissionStatus: "unknown", type: t.type, startAt: null }} onToggle={() => setDone(old => old.includes(t.code) ? old.filter(c => c !== t.code) : [...old, t.code])} />
                  <TaskLine title={<button type="button" aria-expanded={opened === t.code} className="text-left hover:underline" onClick={() => setOpened(opened === t.code ? null : t.code)}>{t.title}</button>}
                    course={{code: t.code, color: COURSE_COLORS[samples.indexOf(t)]}} exam={t.type === "midterm" ? TYPE_LABELS[t.type] : undefined} due={t.due} done={complete}
                    dueClass={t.group === "Due today" ? "text-accent-text" : "text-ink-2"}>
                    {t.code === "MGT 71" && <div className="mt-1.5"><button type="button" aria-label="View deadline evidence for Problem Set 5" aria-expanded={opened === t.code} onClick={() => setOpened(opened === t.code ? null : t.code)}><ChangeLine before="Tue, Dec 1" after="Wed, Dec 2" /></button></div>}
                    {opened === t.code && <div className="mt-2 rounded-md bg-subtle p-3 text-small text-ink-2">{t.code === "MGT 71" && <p className="mb-2 border-b border-line pb-2"><strong>Canvas feed</strong><span className="mt-1 block">Originally due Tue, Dec 1 at 5 PM.</span></p>}
                      <strong>{SOURCE_NAMES[t.sources[0]]}</strong><blockquote className="mt-1">“{t.quote}”</blockquote></div>}
                  </TaskLine>
                </li>;
              })}</ul>
            </section>;
          })}
          {view === "Upcoming" && samples.every(t => t.group !== "Later this week" || done.includes(t.code)) && <p className="text-ink-2">Nothing else is due later this week.</p>}
        </div>
      </div>
    </section>
  );
}
