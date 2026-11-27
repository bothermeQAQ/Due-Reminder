"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { AlertTriangle, Check, ExternalLink, Layers } from "lucide-react";
import { useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import { dueLabel, isDone, TONE_CLASS, urgency } from "@/lib/tasks";
import type { TaskDTO } from "@/lib/types";
import { cn, useToast } from "@/components/ui";
import { DateStatusBadge, SubmissionBadge } from "./badges";

export function DoneCheckbox({ done, onToggle, label }: { done: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      onClick={onToggle}
      className={cn("grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500", done ? "border-emerald-500 bg-emerald-500 text-white" : "border-slate-300 bg-white text-transparent hover:border-brand-500 hover:text-brand-300")}
    >
      <Check className="h-3 w-3" strokeWidth={3} />
    </button>
  );
}

export function TaskRow({ t, tz, showSources, compact, stacked }: { t: TaskDTO; tz: string; showSources?: boolean; compact?: boolean; stacked?: boolean }) {
  const path = usePathname();
  const sp = useSearchParams();
  const toast = useToast();
  const [now] = useState(() => Date.now());
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const href = (() => {
    const p = new URLSearchParams(sp.toString());
    p.set("task", t.id);
    return `${path}?${p}`;
  })();
  const done = optimistic ?? t.status === "done";
  const finished = done || isDone(t);
  const tone = urgency(t, now);
  const due = dueLabel(t, tz, now);
  const toggle = async () => {
    setOptimistic(!done);
    try {
      await api(`/api/tasks/${t.id}`, { method: "PATCH", json: { status: done ? "open" : "done" } });
      await refreshAll();
      if (!done) toast("ok", `Done: ${t.title}`);
    } catch (e) {
      setOptimistic(null);
      toast("error", (e as Error).message);
    }
  };
  const color = t.course?.color ?? "#94a3b8";
  return (
    <li className={cn("group relative -mx-2 flex items-center gap-3 rounded-lg px-2 transition-colors hover:bg-slate-50", compact ? "py-1.5" : "py-2.5", t.lifecycle !== "active" && "opacity-60")}>
      <DoneCheckbox done={done} onToggle={toggle} label={done ? `Mark ${t.title} as not done` : `Mark ${t.title} as done`} />
      <span className="h-8 w-[3px] shrink-0 rounded-full" style={{ background: color }} aria-hidden />
      <div className="min-w-0 flex-1">
        <Link href={href} scroll={false} className={cn("block truncate text-[14px] font-medium text-slate-900 hover:text-brand-700", finished && "text-slate-400 line-through")}>
          {t.title}
        </Link>
        {stacked && (
          <div className={cn("mt-0.5 text-[12px] font-medium", finished ? "text-slate-400" : TONE_CLASS[tone])}>
            {due.primary}
            {due.secondary && <span className="font-normal text-slate-400"> · {due.secondary}</span>}
          </div>
        )}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-slate-500">
          <span className="font-medium" style={{ color }}>
            {t.course?.code ?? "No course"}
          </span>
          <span className="text-slate-300">•</span>
          <span>{TYPE_LABELS[t.type]}</span>
          {t.lateDueAt && !finished && <span className="text-slate-400">• late window</span>}
          <DateStatusBadge status={t.dateStatus} />
          <SubmissionBadge s={t.submissionStatus} />
          {t.lifecycle === "cancelled" && <span className="font-medium text-slate-600">• Cancelled</span>}
          {t.lifecycle === "removed_at_source" && <span className="font-medium text-amber-700">• Removed at source</span>}
          {t.pendingConflicts > 0 && (
            <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
              <AlertTriangle className="h-3 w-3" /> Sources disagree
            </span>
          )}
          {showSources && t.sourceTypes.length > 1 && (
            <span className="inline-flex items-center gap-0.5 text-slate-400" title={`${t.sourceTypes.length} sources merged`}>
              <Layers className="h-3 w-3" /> {t.sourceTypes.length}
            </span>
          )}
        </div>
      </div>
      {!stacked && (
        <div className="shrink-0 text-right">
          <div className={cn("text-[13px] font-medium tabular-nums", finished ? "text-slate-400" : TONE_CLASS[tone])}>{due.primary}</div>
          {due.secondary && <div className="text-[11px] text-slate-400">{due.secondary}</div>}
        </div>
      )}
      {t.url && /^https?:\/\//.test(t.url) && (
        <a href={t.url} target="_blank" rel="noreferrer noopener" className="hidden h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-white hover:text-slate-700 group-hover:grid" aria-label="Open original" title="Open original">
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
    </li>
  );
}
