"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Pencil } from "lucide-react";
import { useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { DATE_STATUS_LABEL, fmtDate, isoToLocalInput, localInputToIso, TYPE_LABELS } from "@/lib/format";
import type { ImportBatchDTO, ImportItemDTO, TaskType } from "@/lib/types";
import { Badge, Button, Card, cn, Empty, ErrorText, Input, Label, ListSkeleton, Modal, Select, useToast } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";

const ACTION: Record<string, { label: string; color: string }> = {
  create: { label: "New task", color: "blue" },
  update: { label: "Updates existing", color: "purple" },
  merge: { label: "Merges with existing", color: "green" },
  duplicate: { label: "Already imported", color: "gray" },
  conflict: { label: "Conflicts", color: "yellow" },
  cancel: { label: "Cancels task", color: "red" },
  skip: { label: "Skipped", color: "gray" },
  invalid: { label: "Invalid", color: "red" },
};

function chipLabel(k: string, n: number) {
  const one = n === 1;
  switch (k) {
    case "create":
      return one ? "new task" : "new tasks";
    case "update":
      return one ? "update to an existing task" : "updates to existing tasks";
    case "merge":
      return one ? "matches an existing task" : "match existing tasks";
    case "duplicate":
      return "already imported";
    case "conflict":
      return one ? "conflict" : "conflicts";
    case "cancel":
      return one ? "cancellation" : "cancellations";
    case "needsdate":
      return one ? "needs a date" : "need a date";
    default:
      return k;
  }
}

function confColor(c: number) {
  return c >= 0.8 ? "green" : c >= 0.6 ? "yellow" : "red";
}

function EditItem({ batchId, item, tz, onClose }: { batchId: string; item: ImportItemDTO; tz: string; onClose: () => void }) {
  const c = item.candidate;
  const [title, setTitle] = useState(c.title);
  const [type, setType] = useState<TaskType>(c.type);
  const [courseCode, setCourseCode] = useState(c.courseCode ?? "");
  const [due, setDue] = useState(isoToLocalInput(c.dueAt, tz));
  const [late, setLate] = useState(isoToLocalInput(c.lateDueAt, tz));
  const [mergeNew, setMergeNew] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/imports/${batchId}/items/${item.id}`, {
        method: "PATCH",
        json: { title, type, courseCode: courseCode || null, dueAt: localInputToIso(due, tz), lateDueAt: localInputToIso(late, tz), allDay: false, ...(mergeNew ? { mergeInto: "new" } : {}), decision: "accepted" },
      });
      await refreshAll();
      onClose();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <blockquote className="rounded-md bg-slate-50 p-2 text-xs italic text-slate-700">“{c.evidence}”{c.page ? ` — page ${c.page}` : ""}</blockquote>
      <div>
        <Label htmlFor="ei-title">Title</Label>
        <Input id="ei-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="ei-type">Type</Label>
          <Select id="ei-type" value={type} onChange={(e) => setType(e.target.value as TaskType)}>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="ei-course">Course code</Label>
          <Input id="ei-course" value={courseCode} onChange={(e) => setCourseCode(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="ei-due">Due ({tz})</Label>
          <Input id="ei-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="ei-late">Late deadline</Label>
          <Input id="ei-late" type="datetime-local" value={late} onChange={(e) => setLate(e.target.value)} />
        </div>
      </div>
      {(item.previewAction === "merge" || item.previewAction === "update" || item.previewAction === "conflict" || item.previewNote?.includes("Possible duplicate")) && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={mergeNew} onChange={(e) => setMergeNew(e.target.checked)} /> This is a different item — create a separate task instead of merging
        </label>
      )}
      <ErrorText error={err} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" loading={busy} onClick={save}>
          Save &amp; select
        </Button>
      </div>
    </div>
  );
}

export default function BatchPage() {
  const { id } = useParams<{ id: string }>();
  const tz = useTz();
  const router = useRouter();
  const toast = useToast();
  const { data: b, error, mutate } = useApi<ImportBatchDTO>(`/api/imports/${id}`);
  const [editing, setEditing] = useState<ImportItemDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const open = b?.status === "pending_review";
  const setDecision = async (item: ImportItemDTO, decision: "accepted" | "rejected") => {
    await api(`/api/imports/${id}/items/${item.id}`, { method: "PATCH", json: { decision } });
    mutate();
  };
  const all = async (decision: "accepted" | "rejected") => {
    await api(`/api/imports/${id}/decide-all`, { method: "POST", json: { decision } });
    mutate();
  };
  const commit = async () => {
    setBusy(true);
    try {
      const r = await api<{ stats: Record<string, number> | null }>(`/api/imports/${id}/commit`, { method: "POST" });
      const s = r.stats;
      toast("ok", s ? `Imported: ${s.created} new, ${s.updated} updated, ${s.linked + s.unchanged} merged/unchanged${s.conflicts ? `, ${s.conflicts} conflict(s) to check` : ""}` : "Nothing selected");
      await refreshAll();
      router.push("/tasks");
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    await api(`/api/imports/${id}/discard`, { method: "POST" });
    await refreshAll();
    router.push("/review");
  };
  if (error) return <p className="text-red-600">{(error as Error).message}</p>;
  if (!b) return <ListSkeleton rows={6} />;
  const warnings = (b.meta?.warnings as string[] | undefined) ?? [];
  const accepted = b.items!.filter((i) => i.decision === "accepted").length;
  return (
    <>
      <Link href="/review" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:underline">
        <ArrowLeft className="h-4 w-4" /> Import &amp; review
      </Link>
      <PageHeader
        title={b.label}
        description={
          <>
            {b.items!.length} extracted item(s){b.referenceDate ? ` · relative dates resolved against ${fmtDate(b.referenceDate, tz, { allDay: true })}` : ""}
            {typeof b.meta?.pages === "number" ? ` · ${b.meta.pages} page(s)` : ""}
            {Array.isArray(b.meta?.ocrPages) && (b.meta.ocrPages as number[]).length ? ` · OCR used on page ${(b.meta.ocrPages as number[]).join(", ")}` : ""}
          </>
        }
        actions={
          open ? (
            <>
              <Button size="sm" onClick={() => all("accepted")}>Select all</Button>
              <Button size="sm" onClick={() => all("rejected")}>Select none</Button>
              <Button size="sm" variant="ghost" onClick={discard}>
                Discard
              </Button>
            </>
          ) : (
            <Badge color={b.status === "committed" ? "green" : "gray"}>{b.status === "committed" ? `Imported ${fmtDate(b.committedAt, tz)}` : "Discarded"}</Badge>
          )
        }
      />
      {b.items!.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {Object.entries(
            b.items!.reduce<Record<string, number>>((m, i) => {
              const k = i.candidate.dateStatus === "week_only" || i.candidate.dateStatus === "tbd" ? "needsdate" : i.previewAction ?? "create";
              m[k] = (m[k] ?? 0) + 1;
              return m;
            }, {}),
          ).map(([k, n]) => (
            <span key={k} className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[12px] font-medium text-slate-700 shadow-card ring-1 ring-slate-200/70">
              <span className={cn("h-2 w-2 rounded-full", k === "create" ? "bg-brand-500" : k === "update" || k === "cancel" ? "bg-violet-500" : k === "conflict" ? "bg-amber-500" : k === "needsdate" ? "bg-amber-300" : k === "merge" ? "bg-emerald-500" : "bg-slate-300")} />
              {n} {chipLabel(k, n)}
            </span>
          ))}
        </div>
      )}
      {warnings.length > 0 && (
        <div className="mb-4 rounded-xl bg-amber-50 p-3.5 text-[13px] text-amber-900 ring-1 ring-amber-200">
          <ul className="list-disc space-y-0.5 pl-5">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <Card>
        {b.items!.length === 0 ? (
          <Empty>No deadlines were found. Try another file, paste the text, or add tasks manually.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {b.items!.map((item) => {
              const c = item.candidate;
              const act = ACTION[item.previewAction ?? "create"] ?? ACTION.create;
              const selected = item.decision === "accepted";
              return (
                <li key={item.id} className={cn("flex gap-3 py-3", !selected && "opacity-75")}>
                  <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" disabled={!open} checked={selected} onChange={(e) => setDecision(item, e.target.checked ? "accepted" : "rejected")} aria-label={`Import ${c.title}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{c.title}</span>
                      {c.courseCode && <Badge color="blue">{c.courseCode}</Badge>}
                      <Badge>{TYPE_LABELS[c.type]}</Badge>
                      <Badge color={act.color}>{act.label}</Badge>
                      <Badge color={confColor(c.confidence)} title="Extraction confidence">
                        {Math.round(c.confidence * 100)}%
                      </Badge>
                      {c.extractor === "ai" && <Badge color="purple">AI suggestion</Badge>}
                      {c.edited && <Badge color="green">Edited</Badge>}
                      {c.intent && c.intent !== "info" && <Badge color="yellow">{c.intent}</Badge>}
                    </div>
                    <p className="mt-1 text-sm text-slate-700">
                      {c.startAt && c.dueAt && ["exam", "midterm", "final", "quiz"].includes(c.type) ? (
                        <>
                          When <strong>{fmtDate(c.startAt, tz)}</strong>
                          {c.endAt && <>–{fmtDate(c.endAt, tz).split(", ").pop()}</>}
                        </>
                      ) : c.dueAt ? (
                        <>
                          Due <strong>{fmtDate(c.dueAt, tz, { allDay: c.allDay })}</strong>
                          {c.allDay && " (time not stated)"}
                        </>
                      ) : c.startAt && c.endAt ? (
                        <>
                          {c.dateText ?? "Window"}: {fmtDate(c.startAt, tz, { allDay: true })} – {fmtDate(c.endAt, tz, { allDay: true })} <Badge color="yellow">{DATE_STATUS_LABEL[c.dateStatus]}</Badge>
                        </>
                      ) : (
                        <Badge color="yellow">{c.dateText ?? DATE_STATUS_LABEL[c.dateStatus]}</Badge>
                      )}
                      {c.lateDueAt && <> · late deadline {fmtDate(c.lateDueAt, tz)}</>}
                      {c.dueAt && c.dateStatus !== "confirmed" && c.dateStatus !== "time_assumed" && <> <Badge color="yellow">{DATE_STATUS_LABEL[c.dateStatus]}</Badge></>}
                    </p>
                    <blockquote className="mt-1 border-l-2 border-slate-200 pl-2 text-xs text-slate-600">
                      “{c.evidence.slice(0, 260)}”{c.page ? ` — page ${c.page}` : ""}
                    </blockquote>
                    {item.previewNote && <p className="mt-1 text-xs text-slate-600">{item.previewNote}</p>}
                    {c.warnings.length > 0 && <p className="mt-1 text-xs text-amber-700">{c.warnings.join(" ")}</p>}
                    {item.resultTaskId && (
                      <Link href={`/tasks?task=${item.resultTaskId}`} className="mt-1 inline-block text-xs text-blue-700 hover:underline">
                        Open task
                      </Link>
                    )}
                  </div>
                  {open && (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(item)} aria-label="Edit item">
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {open && b.items!.length > 0 && (
        <div className="sticky bottom-20 z-20 mt-4 md:bottom-4">
          <div className="mx-auto flex max-w-xl items-center justify-between gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-pop">
            <span className="text-[13px]">
              <strong>{accepted}</strong> of {b.items!.length} selected
            </span>
            <Button variant="primary" loading={busy} onClick={commit} disabled={accepted === 0}>
              Import {accepted} selected
            </Button>
          </div>
        </div>
      )}
      <Modal open={!!editing} onClose={() => setEditing(null)} title="Edit before importing">
        {editing && (
          <EditItem
            batchId={id}
            item={editing}
            tz={tz}
            onClose={() => {
              setEditing(null);
              mutate();
            }}
          />
        )}
      </Modal>
    </>
  );
}
