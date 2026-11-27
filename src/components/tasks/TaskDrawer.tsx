"use client";
import { AlertTriangle, Ban, CalendarClock, Check, ClipboardCheck, ExternalLink, FileText, Globe, Mail, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { DATE_STATUS_LABEL, fmtChangeValue, fmtDate, relative, SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import { dueLabel, eventAt, isDone, TONE_CLASS, urgency } from "@/lib/tasks";
import type { SourceDTO, TaskDetailDTO } from "@/lib/types";
import { Badge, Button, cn, Drawer, LineTabs, ListSkeleton, useToast } from "@/components/ui";
import { SubmissionBadge } from "./badges";
import { TaskForm } from "./TaskForm";

const FIELD_LABEL: Record<string, string> = { due_at: "Due date", late_due_at: "Late deadline", lifecycle: "Status at source", status: "Completion", title: "Title", submission_status: "Submission" };

function safeHref(u: string | null | undefined) {
  return u && /^https?:\/\//.test(u) ? u : null;
}

function SourceIcon({ type }: { type: string }) {
  const cls = "h-4 w-4";
  if (type.startsWith("canvas")) return <CalendarClock className={cls} />;
  if (type.startsWith("gradescope")) return <ClipboardCheck className={cls} />;
  if (type.includes("email") || type === "gmail") return <Mail className={cls} />;
  if (type.startsWith("syllabus")) return <FileText className={cls} />;
  if (type === "web" || type === "github") return <Globe className={cls} />;
  return <Check className={cls} />;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 py-2.5 text-[14px] last:border-0">
      <dt className="shrink-0 text-slate-500">{label}</dt>
      <dd className="min-w-0 text-right font-medium text-slate-800">{children}</dd>
    </div>
  );
}

function SourceCard({ s, tz }: { s: SourceDTO; tz: string }) {
  const page = typeof s.evidenceLocation?.page === "number" ? (s.evidenceLocation.page as number) : null;
  const subject = typeof s.evidenceLocation?.subject === "string" ? (s.evidenceLocation.subject as string) : null;
  return (
    <li className={cn("rounded-xl p-3.5 ring-1", s.ownsDueDate ? "bg-emerald-50/40 ring-emerald-200" : "ring-slate-200", s.removedAt && "opacity-60")}>
      <div className="flex items-start gap-2.5">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500">
          <SourceIcon type={s.sourceType} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-semibold text-slate-800">{SOURCE_NAMES[s.sourceType] ?? s.sourceType}</span>
            {s.ownsDueDate && <Badge color="green">Sets the deadline</Badge>}
            {s.removedAt && <Badge color="red">Removed {fmtDate(s.removedAt, tz, { allDay: true })}</Badge>}
            <span className="ml-auto text-[11px] text-slate-400">{Math.round(s.confidence * 100)}% confident</span>
          </div>
          {s.sourceLabel && <p className="truncate text-[12px] text-slate-500">{s.sourceLabel}</p>}
          {s.observedDueAt && (
            <p className="mt-1 text-[12px] text-slate-600">
              Says due <strong>{fmtDate(s.observedDueAt, tz)}</strong>
              {s.observedLateDueAt ? ` · late ${fmtDate(s.observedLateDueAt, tz)}` : ""}
            </p>
          )}
          {s.evidence && <blockquote className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-[12px] leading-relaxed text-slate-700">“{s.evidence}”</blockquote>}
          <p className="mt-1.5 text-[11px] text-slate-400">
            {page !== null && `Page ${page} · `}
            {subject && `Email “${subject}” · `}
            Seen {relative(s.lastSeenAt)}
            {safeHref(s.sourceUrl) && (
              <>
                {" · "}
                <a href={safeHref(s.sourceUrl)!} target="_blank" rel="noreferrer noopener" className="font-medium text-brand-600 hover:underline">
                  Open source
                </a>
              </>
            )}
          </p>
        </div>
      </div>
    </li>
  );
}

export function TaskDrawer({ id, timezone, onClose }: { id: string; timezone: string; onClose: () => void }) {
  const { data: t, error, mutate } = useApi<TaskDetailDTO>(`/api/tasks/${id}`);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<"details" | "sources" | "history">("details");
  const [now] = useState(() => Date.now());
  const toast = useToast();
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      await mutate();
      await refreshAll();
      toast("ok", msg);
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const pending = t?.conflicts.filter((c) => c.status === "pending") ?? [];
  const color = t?.course?.color ?? "#94a3b8";
  const due = t ? dueLabel(t, timezone, now) : null;
  const tone = t ? urgency(t, now) : "normal";
  return (
    <Drawer
      open
      onClose={onClose}
      title={
        t ? (
          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[12px] font-medium">
              <span className="inline-flex items-center gap-1" style={{ color }}>
                <span className="h-2 w-2 rounded-full" style={{ background: color }} />
                {t.course?.code ?? "No course"}
              </span>
              <span className="text-slate-300">•</span>
              <span className="text-slate-500">{TYPE_LABELS[t.type]}</span>
              {t.isDemo && <Badge color="yellow">Demo sample</Badge>}
            </div>
            <p className={cn("text-lg font-semibold leading-snug", isDone(t) && "text-slate-400 line-through")}>{t.title}</p>
            {due && (
              <p className={cn("mt-0.5 text-[13px] font-medium", isDone(t) ? "text-emerald-600" : TONE_CLASS[tone])}>
                {isDone(t) ? (t.status === "done" ? "Done" : "Submitted") : `${due.primary}${due.secondary ? ` · ${due.secondary}` : ""}`}
              </p>
            )}
          </div>
        ) : (
          "Task"
        )
      }
      header={
        t && !editing ? (
          <LineTabs
            value={tab}
            onChange={setTab}
            options={[
              { value: "details", label: "Details" },
              { value: "sources", label: "Sources", count: t.sources.length },
              { value: "history", label: "History", count: t.changes.length },
            ]}
          />
        ) : undefined
      }
    >
      {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
      {!t && !error && <ListSkeleton rows={5} />}
      {t && editing && (
        <TaskForm
          task={t}
          tz={timezone}
          onDone={() => {
            setEditing(false);
            mutate();
          }}
        />
      )}
      {t && !editing && (
        <div className="space-y-5">
          {pending.length > 0 && (
            <section className="space-y-2">
              {pending.map((c) => (
                <div key={c.id} className="rounded-xl bg-amber-50 p-3.5 text-[13px] ring-1 ring-amber-200">
                  <p className="flex items-center gap-1.5 font-semibold text-amber-900">
                    <AlertTriangle className="h-4 w-4" /> Sources disagree
                  </p>
                  <p className="mt-1 text-amber-900">
                    <strong>{SOURCE_NAMES[c.sourceType ?? ""] ?? c.sourceType}</strong> says {FIELD_LABEL[c.field]?.toLowerCase() ?? c.field} is <strong>{fmtChangeValue(c.field, c.proposedValue, timezone)}</strong>. Current: {fmtChangeValue(c.field, c.currentValue, timezone)}.
                  </p>
                  <p className="mt-0.5 text-[12px] text-amber-800/80">Why you’re asked: {c.reason}.</p>
                  {c.evidence && <blockquote className="mt-2 rounded-lg bg-white/70 px-3 py-2 text-[12px] italic text-slate-700">“{c.evidence}”</blockquote>}
                  <div className="mt-2.5 flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => act(() => api(`/api/conflicts/${c.id}`, { method: "POST", json: { accept: true } }), "Updated from source")}>
                      Use this
                    </Button>
                    <Button size="sm" onClick={() => act(() => api(`/api/conflicts/${c.id}`, { method: "POST", json: { accept: false } }), "Kept current value")}>
                      Keep current
                    </Button>
                  </div>
                </div>
              ))}
            </section>
          )}

          <div className="flex flex-wrap gap-2">
            <Button variant={t.status === "done" ? "secondary" : "primary"} size="sm" onClick={() => act(() => api(`/api/tasks/${t.id}`, { method: "PATCH", json: { status: t.status === "done" ? "open" : "done" } }), t.status === "done" ? "Marked open" : "Marked done — reminders stopped")}>
              {t.status === "done" ? (
                <>
                  <RotateCcw className="h-4 w-4" /> Mark not done
                </>
              ) : (
                <>
                  <Check className="h-4 w-4" /> Mark done
                </>
              )}
            </Button>
            <Button size="sm" onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
            {safeHref(t.url) && (
              <a href={safeHref(t.url)!} target="_blank" rel="noreferrer noopener">
                <Button size="sm" variant="ghost">
                  <ExternalLink className="h-4 w-4" /> Open original
                </Button>
              </a>
            )}
          </div>

          {tab === "details" && (
            <>
              <dl>
                <Row label={["exam", "midterm", "final"].includes(t.type) ? "When" : "Due"}>{eventAt(t) ? fmtDate(eventAt(t), timezone, { allDay: t.allDay, withYear: true }) : `${due?.primary ?? "TBD"}${due?.secondary && due.secondary !== "no date yet" ? ` (${due.secondary})` : ""}`}</Row>
                {t.endAt && t.startAt && <Row label="Ends">{fmtDate(t.endAt, timezone)}</Row>}
                {t.lateDueAt && <Row label="Late deadline">{fmtDate(t.lateDueAt, timezone)}</Row>}
                {t.releaseAt && <Row label="Released">{fmtDate(t.releaseAt, timezone)}</Row>}
                <Row label="Date confidence">{t.dateStatus === "confirmed" ? "Confirmed by source" : DATE_STATUS_LABEL[t.dateStatus]}</Row>
                <Row label="Submission">
                  <SubmissionBadge s={t.submissionStatus} />
                  {["unknown", "not_submitted"].includes(t.submissionStatus) && <span className="text-slate-400">{t.submissionStatus === "unknown" ? "Unknown" : "Not submitted"}</span>}
                </Row>
                <Row label="Timezone">{timezone}</Row>
                <Row label="Merged from">{t.sources.length} source{t.sources.length === 1 ? "" : "s"}</Row>
              </dl>
              {t.description && <p className="whitespace-pre-line rounded-xl bg-slate-50 p-3.5 text-[13px] leading-relaxed text-slate-700">{t.description}</p>}
              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                {t.lifecycle !== "active" ? (
                  <Button size="sm" variant="ghost" onClick={() => act(() => api(`/api/tasks/${t.id}`, { method: "PATCH", json: { lifecycle: "active" } }), "Restored")}>
                    <RotateCcw className="h-4 w-4" /> Restore
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => act(() => api(`/api/tasks/${t.id}`, { method: "PATCH", json: { lifecycle: "cancelled" } }), "Marked cancelled")}>
                    <Ban className="h-4 w-4" /> Mark cancelled
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-600 hover:bg-red-50 hover:text-red-700"
                  onClick={() => {
                    if (confirm("Delete this task? It won't be re-imported by future syncs."))
                      act(async () => {
                        await api(`/api/tasks/${t.id}`, { method: "DELETE" });
                        onClose();
                      }, "Task deleted");
                  }}
                >
                  <Trash2 className="h-4 w-4" /> Delete
                </Button>
              </div>
            </>
          )}

          {tab === "sources" && (
            <ul className="space-y-2.5">
              {t.sources.map((s) => (
                <SourceCard key={s.id} s={s} tz={timezone} />
              ))}
            </ul>
          )}

          {tab === "history" &&
            (t.changes.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-slate-500">No changes recorded yet.</p>
            ) : (
              <ol className="relative space-y-4 border-l border-slate-200 pl-5">
                {t.changes.map((c) => (
                  <li key={c.id} className="relative text-[13px]">
                    <span className="absolute -left-[25px] top-1 h-2.5 w-2.5 rounded-full bg-brand-500 ring-4 ring-white" />
                    <p className="text-slate-800">
                      <span className="font-semibold">{FIELD_LABEL[c.field] ?? c.field}</span>: <span className="text-slate-400 line-through">{fmtChangeValue(c.field, c.oldValue, timezone)}</span> → <strong>{fmtChangeValue(c.field, c.newValue, timezone)}</strong>
                    </p>
                    <p className="text-[12px] text-slate-500">
                      {fmtDate(c.changedAt, timezone)} · {c.kind === "user" ? "by you" : c.kind === "conflict_resolved" ? "you resolved a conflict" : `from ${SOURCE_NAMES[c.sourceType ?? ""] ?? c.sourceType}`}
                    </p>
                    {c.evidence && c.kind !== "user" && <blockquote className="mt-1.5 rounded-lg bg-slate-50 px-3 py-2 text-[12px] italic text-slate-600">“{c.evidence.slice(0, 300)}”</blockquote>}
                  </li>
                ))}
              </ol>
            ))}
        </div>
      )}
    </Drawer>
  );
}
