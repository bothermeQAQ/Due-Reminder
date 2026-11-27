"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { relative, taskWhen } from "@/lib/format";
import type { TaskDTO } from "@/lib/types";
import { cn, useToast } from "@/components/ui";
import { CourseBadge, DateStatusBadge, SubmissionBadge, TypeBadge } from "./badges";

export function TaskRow({ t, tz, showSources }: { t: TaskDTO; tz: string; showSources?: boolean }) {
  const path = usePathname();
  const sp = useSearchParams();
  const toast = useToast();
  const href = (() => {
    const p = new URLSearchParams(sp.toString());
    p.set("task", t.id);
    return `${path}?${p}`;
  })();
  const [now] = useState(() => Date.now());
  const done = t.status === "done";
  const overdue = !done && t.lifecycle === "active" && t.dueAt && new Date(t.dueAt).getTime() < now && !["submitted", "graded", "excused"].includes(t.submissionStatus);
  const toggle = async () => {
    try {
      await api(`/api/tasks/${t.id}`, { method: "PATCH", json: { status: done ? "open" : "done" } });
      await refreshAll();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  return (
    <li className={cn("flex items-start gap-3 py-2.5", t.lifecycle !== "active" && "opacity-60")}>
      <input type="checkbox" aria-label={done ? "Mark as not done" : "Mark as done"} checked={done} onChange={toggle} className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600" />
      <div className="min-w-0 flex-1">
        <Link href={href} scroll={false} className={cn("block truncate text-sm font-medium text-slate-900 hover:underline", done && "line-through text-slate-500")}>
          {t.title}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
          <CourseBadge course={t.course} />
          <TypeBadge type={t.type} />
          <span className={cn(overdue && "font-medium text-red-600")}>{taskWhen(t, tz)}</span>
          {t.dueAt && t.lifecycle === "active" && !done && <span className="text-slate-400">· {relative(t.dueAt)}</span>}
          {t.lateDueAt && <span className="text-slate-500">· late until {taskWhen({ ...t, dueAt: t.lateDueAt, allDay: false }, tz)}</span>}
          <DateStatusBadge status={t.dateStatus} />
          <SubmissionBadge s={t.submissionStatus} />
          {t.lifecycle === "cancelled" && <span className="font-medium text-slate-700">Cancelled</span>}
          {t.lifecycle === "removed_at_source" && <span className="font-medium text-amber-700">Removed at source</span>}
          {t.pendingConflicts > 0 && (
            <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5" /> Sources disagree
            </span>
          )}
          {showSources && t.sourceTypes.length > 1 && <span className="text-slate-400">· {t.sourceTypes.length} sources</span>}
        </div>
      </div>
    </li>
  );
}
