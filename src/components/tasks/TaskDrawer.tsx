"use client";
import { ExternalLink, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { DATE_STATUS_LABEL, fmtChangeValue, fmtDate, SOURCE_NAMES, taskWhen } from "@/lib/format";
import type { TaskDetailDTO } from "@/lib/types";
import { Badge, Button, Drawer, Spinner, useToast } from "@/components/ui";
import { CourseBadge, SubmissionBadge, TypeBadge } from "./badges";
import { TaskForm } from "./TaskForm";

const FIELD_LABEL: Record<string, string> = { due_at: "Due date", late_due_at: "Late deadline", lifecycle: "Status at source", status: "Completion", title: "Title", submission_status: "Submission" };

function safeHref(u: string | null | undefined) {
  return u && /^https?:\/\//.test(u) ? u : null;
}

export function TaskDrawer({ id, timezone, onClose }: { id: string; timezone: string; onClose: () => void }) {
  const { data: t, error, mutate } = useApi<TaskDetailDTO>(`/api/tasks/${id}`);
  const [editing, setEditing] = useState(false);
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
  return (
    <Drawer open onClose={onClose} title={t ? t.title : "Task"}>
      {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
      {!t && !error && <Spinner />}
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
          <div className="flex flex-wrap items-center gap-1.5">
            <CourseBadge course={t.course} />
            <TypeBadge type={t.type} />
            <SubmissionBadge s={t.submissionStatus} />
            {t.dateStatus !== "confirmed" && <Badge color="yellow">{DATE_STATUS_LABEL[t.dateStatus]}</Badge>}
            {t.lifecycle !== "active" && <Badge color="red">{t.lifecycle === "cancelled" ? "Cancelled" : "Removed at source"}</Badge>}
            {t.isDemo && <Badge color="yellow">Demo sample</Badge>}
          </div>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-1.5 text-sm">
            <dt className="text-slate-500">{["exam", "midterm", "final"].includes(t.type) ? "When" : "Due"}</dt>
            <dd className="font-medium">{taskWhen(t, timezone)}</dd>
            {t.lateDueAt && (
              <>
                <dt className="text-slate-500">Late deadline</dt>
                <dd>{fmtDate(t.lateDueAt, timezone)}</dd>
              </>
            )}
            {t.releaseAt && (
              <>
                <dt className="text-slate-500">Released</dt>
                <dd>{fmtDate(t.releaseAt, timezone)}</dd>
              </>
            )}
            <dt className="text-slate-500">Timezone</dt>
            <dd>{timezone}</dd>
            <dt className="text-slate-500">Completion</dt>
            <dd>{t.status === "done" ? `Done ${t.completedAt ? fmtDate(t.completedAt, timezone) : ""}` : "Open"}</dd>
            {safeHref(t.url) && (
              <>
                <dt className="text-slate-500">Link</dt>
                <dd>
                  <a href={safeHref(t.url)!} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
                    Open original <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </dd>
              </>
            )}
          </dl>
          {t.description && <p className="whitespace-pre-line rounded-md bg-slate-50 p-3 text-sm text-slate-700">{t.description}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant={t.status === "done" ? "secondary" : "primary"} size="sm" onClick={() => act(() => api(`/api/tasks/${t.id}`, { method: "PATCH", json: { status: t.status === "done" ? "open" : "done" } }), t.status === "done" ? "Marked open" : "Marked done — reminders stopped")}>
              {t.status === "done" ? "Mark not done" : "Mark done"}
            </Button>
            <Button size="sm" onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
            {t.lifecycle !== "active" && (
              <Button size="sm" onClick={() => act(() => api(`/api/tasks/${t.id}`, { method: "PATCH", json: { lifecycle: "active" } }), "Restored")}>
                Restore
              </Button>
            )}
            {t.lifecycle === "active" && (
              <Button size="sm" variant="ghost" onClick={() => act(() => api(`/api/tasks/${t.id}`, { method: "PATCH", json: { lifecycle: "cancelled" } }), "Marked cancelled")}>
                Mark cancelled
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="text-red-600"
              onClick={() => {
                if (confirm("Delete this task? It won't be re-imported by future syncs.")) act(async () => {
                  await api(`/api/tasks/${t.id}`, { method: "DELETE" });
                  onClose();
                }, "Task deleted");
              }}
            >
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          </div>

          {t.conflicts.filter((c) => c.status === "pending").length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-amber-800">Sources disagree</h3>
              <ul className="space-y-2">
                {t.conflicts
                  .filter((c) => c.status === "pending")
                  .map((c) => (
                    <li key={c.id} className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm">
                      <p>
                        <strong>{SOURCE_NAMES[c.sourceType ?? ""] ?? c.sourceType}</strong> says {FIELD_LABEL[c.field] ?? c.field} is <strong>{fmtChangeValue(c.field, c.proposedValue, timezone)}</strong> (current: {fmtChangeValue(c.field, c.currentValue, timezone)}).
                      </p>
                      <p className="mt-1 text-xs text-slate-600">{c.reason}</p>
                      {c.evidence && <blockquote className="mt-2 border-l-2 border-amber-300 pl-2 text-xs italic text-slate-700">“{c.evidence}”</blockquote>}
                      <div className="mt-2 flex gap-2">
                        <Button size="sm" variant="primary" onClick={() => act(() => api(`/api/conflicts/${c.id}`, { method: "POST", json: { accept: true } }), "Updated from source")}>
                          Use this
                        </Button>
                        <Button size="sm" onClick={() => act(() => api(`/api/conflicts/${c.id}`, { method: "POST", json: { accept: false } }), "Kept current value")}>
                          Keep current
                        </Button>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-sm font-semibold">Sources ({t.sources.length})</h3>
            <ul className="space-y-2">
              {t.sources.map((s) => (
                <li key={s.id} className="rounded-md border border-slate-200 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{s.sourceLabel ?? SOURCE_NAMES[s.sourceType] ?? s.sourceType}</span>
                    <span className="flex gap-1">
                      {s.ownsDueDate && <Badge color="green">Sets the deadline</Badge>}
                      {s.removedAt && <Badge color="red">Removed {fmtDate(s.removedAt, timezone, { allDay: true })}</Badge>}
                      <Badge>{Math.round(s.confidence * 100)}%</Badge>
                    </span>
                  </div>
                  {s.observedDueAt && <p className="mt-1 text-xs text-slate-600">Says due {fmtDate(s.observedDueAt, timezone)}{s.observedLateDueAt ? ` · late ${fmtDate(s.observedLateDueAt, timezone)}` : ""}</p>}
                  {s.evidence && <blockquote className="mt-2 border-l-2 border-slate-300 pl-2 text-xs text-slate-700">“{s.evidence}”</blockquote>}
                  <p className="mt-1 text-xs text-slate-500">
                    {typeof s.evidenceLocation?.page === "number" && `Page ${s.evidenceLocation.page} · `}
                    {typeof s.evidenceLocation?.subject === "string" && `Email “${s.evidenceLocation.subject}” · `}
                    First seen {fmtDate(s.firstSeenAt, timezone)} · last seen {fmtDate(s.lastSeenAt, timezone)}
                    {safeHref(s.sourceUrl) && (
                      <>
                        {" · "}
                        <a href={safeHref(s.sourceUrl)!} target="_blank" rel="noreferrer noopener" className="text-blue-700 hover:underline">
                          view source
                        </a>
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Change history</h3>
            {t.changes.length === 0 ? (
              <p className="text-sm text-slate-500">No changes recorded.</p>
            ) : (
              <ol className="space-y-2 border-l border-slate-200 pl-4">
                {t.changes.map((c) => (
                  <li key={c.id} className="text-sm">
                    <p>
                      <span className="font-medium">{FIELD_LABEL[c.field] ?? c.field}</span>: {fmtChangeValue(c.field, c.oldValue, timezone)} → <strong>{fmtChangeValue(c.field, c.newValue, timezone)}</strong>
                    </p>
                    <p className="text-xs text-slate-500">
                      {fmtDate(c.changedAt, timezone)} · {c.kind === "user" ? "by you" : c.kind === "conflict_resolved" ? "you resolved a conflict" : `from ${SOURCE_NAMES[c.sourceType ?? ""] ?? c.sourceType}`}
                    </p>
                    {c.evidence && c.kind !== "user" && <blockquote className="mt-1 border-l-2 border-slate-200 pl-2 text-xs italic text-slate-600">“{c.evidence.slice(0, 300)}”</blockquote>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
