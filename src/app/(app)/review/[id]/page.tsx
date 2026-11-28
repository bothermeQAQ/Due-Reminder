"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { DATE_STATUS_LABEL, fmtDate, isoToLocalInput, localInputToIso, SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import type { ImportBatchDTO, ImportItemDTO, TaskType } from "@/lib/types";
import { Button, Checkbox, Dialog, Empty, ErrorText, Field, Input, Note, PageTitle, Select, Skeleton, cn, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";

const ACTION: Record<string, { label: string; tone: string }> = {
  create: { label: "New task", tone: "text-accent-text" },
  update: { label: "Updates a task you have", tone: "text-warn" },
  merge: { label: "Same as a task you have", tone: "text-ink-3" },
  duplicate: { label: "Already imported", tone: "text-ink-3" },
  conflict: { label: "Disagrees with a task you have", tone: "text-warn" },
  cancel: { label: "Cancels a task", tone: "text-danger" },
  skip: { label: "Skipped", tone: "text-ink-3" },
  invalid: { label: "Not usable", tone: "text-danger" },
};

function when(c: ImportItemDTO["candidate"], tz: string) {
  const exam = ["exam", "midterm", "final", "quiz"].includes(c.type) && c.startAt;
  if (exam) return `${fmtDate(c.startAt, tz)}${c.endAt ? `–${DateTime.fromISO(c.endAt, { zone: tz }).toFormat("h:mm a")}` : ""}`;
  if (c.dueAt) return `Due ${fmtDate(c.dueAt, tz, { allDay: c.allDay })}${c.allDay ? " (no time given)" : ""}`;
  if (c.startAt && c.endAt) return `${c.dateText ?? "Window"}: ${fmtDate(c.startAt, tz, { allDay: true })} – ${fmtDate(c.endAt, tz, { allDay: true })}`;
  return c.dateText ?? DATE_STATUS_LABEL[c.dateStatus];
}

function EditItem({ batchId, item, tz, onClose }: { batchId: string; item: ImportItemDTO; tz: string; onClose: () => void }) {
  const c = item.candidate;
  const [title, setTitle] = useState(c.title);
  const [type, setType] = useState<TaskType>(c.type);
  const [courseCode, setCourseCode] = useState(c.courseCode ?? "");
  const [due, setDue] = useState(isoToLocalInput(c.dueAt, tz));
  const [late, setLate] = useState(isoToLocalInput(c.lateDueAt, tz));
  const [separate, setSeparate] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const canMerge = ["merge", "update", "conflict"].includes(item.previewAction ?? "") || item.previewNote?.includes("Possible duplicate");
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api(`/api/imports/${batchId}/items/${item.id}`, {
            method: "PATCH",
            json: { title, type, courseCode: courseCode || null, dueAt: localInputToIso(due, tz), lateDueAt: localInputToIso(late, tz), allDay: false, ...(separate ? { mergeInto: "new" } : {}), decision: "accepted" },
          });
          await refreshAll();
          onClose();
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
        }
      }}
    >
      <blockquote className="border-l-2 border-line-strong pl-3 text-small leading-relaxed text-ink-2">
        {c.evidence}
        {c.page ? <span className="text-ink-3"> — page {c.page}</span> : null}
      </blockquote>
      <Field label="Title">{(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          {(id) => (
            <Select id={id} value={type} onChange={(e) => setType(e.target.value as TaskType)}>
              {Object.entries(TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Course code">{(id) => <Input id={id} value={courseCode} onChange={(e) => setCourseCode(e.target.value)} />}</Field>
        <Field label="Due" hint={tz.replace(/_/g, " ")}>
          {(id) => <Input id={id} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />}
        </Field>
        <Field label="Late deadline" hint="Optional">
          {(id) => <Input id={id} type="datetime-local" value={late} onChange={(e) => setLate(e.target.value)} />}
        </Field>
      </div>
      {canMerge && <Checkbox checked={separate} onChange={setSeparate} label="This is a different item — add it as its own task" />}
      <ErrorText error={err} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          Save and include
        </Button>
      </div>
    </form>
  );
}

export default function BatchPage() {
  const { id } = useParams<{ id: string }>();
  const { tz } = useAppData();
  const router = useRouter();
  const toast = useToast();
  const { data: b, error, mutate } = useApi<ImportBatchDTO>(`/api/imports/${id}`);
  const [editing, setEditing] = useState<ImportItemDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const open = b?.status === "pending_review";

  const decide = async (item: ImportItemDTO, decision: "accepted" | "rejected") => {
    await mutate((cur) => (cur ? { ...cur, items: cur.items!.map((i) => (i.id === item.id ? { ...i, decision } : i)) } : cur), { revalidate: false });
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
      toast(s ? `Added ${s.created} new, updated ${s.updated}${s.linked + s.unchanged ? `, ${s.linked + s.unchanged} already known` : ""}${s.conflicts ? ` · ${s.conflicts} disagreement${s.conflicts > 1 ? "s" : ""} to decide` : ""}` : "Nothing was selected");
      await refreshAll();
      router.push("/upcoming");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="text-danger">{(error as Error).message}</p>;
  if (!b) return <Skeleton rows={6} />;
  const items = b.items!;
  const warnings = (b.meta?.warnings as string[] | undefined) ?? [];
  const accepted = items.filter((i) => i.decision === "accepted").length;
  const ocr = Array.isArray(b.meta?.ocrPages) ? (b.meta.ocrPages as number[]) : [];

  return (
    <div className="mx-auto max-w-[820px] pb-24">
      <Link href="/review" className="mb-3 inline-block text-small text-ink-3 hover:text-ink">
        ← Review
      </Link>
      <PageTitle
        title={b.label.replace(/^Syllabus: /, "")}
        sub={[
          SOURCE_NAMES[b.sourceType] ?? b.sourceType,
          `${items.length} item${items.length === 1 ? "" : "s"} found`,
          typeof b.meta?.pages === "number" ? `${b.meta.pages} page${b.meta.pages === 1 ? "" : "s"}` : null,
          ocr.length ? `read with OCR: page ${ocr.join(", ")}` : null,
          b.referenceDate ? `relative dates from ${fmtDate(b.referenceDate, tz, { allDay: true })}` : null,
          b.status === "committed" ? `imported ${fmtDate(b.committedAt, tz)}` : b.status === "discarded" ? "discarded" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          open && (
            <>
              <Button size="sm" variant="ghost" onClick={() => all("accepted")}>
                Include all
              </Button>
              <Button size="sm" variant="ghost" onClick={() => all("rejected")}>
                Include none
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={async () => {
                  await api(`/api/imports/${id}/discard`, { method: "POST" });
                  await refreshAll();
                  toast("Discarded — these items won’t be suggested again unless they change");
                  router.push("/review");
                }}
              >
                Discard
              </Button>
            </>
          )
        }
      />
      {warnings.length > 0 && (
        <Note tone="warn" className="mb-5">
          <ul className="space-y-0.5">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </Note>
      )}
      {items.length === 0 ? (
        <Empty>No deadlines were found in this file. Try pasting the schedule section, or add tasks by hand.</Empty>
      ) : (
        <ul className="border-t border-line">
          {items.map((item) => {
            const c = item.candidate;
            const act = ACTION[item.previewAction ?? "create"] ?? ACTION.create;
            const on = item.decision === "accepted";
            const vague = c.dateStatus === "week_only" || c.dateStatus === "tbd" || c.dateStatus === "derived";
            return (
              <li key={item.id} className={cn("flex gap-3 border-b border-line py-3.5", !on && open && "opacity-70")}>
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]" disabled={!open} checked={on} onChange={(e) => decide(item, e.target.checked ? "accepted" : "rejected")} aria-label={`Include ${c.title}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-body font-medium text-ink">{c.title}</span>
                    <span className="text-meta text-ink-3">
                      {c.courseCode ?? "no course"} · {TYPE_LABELS[c.type]}
                    </span>
                  </div>
                  <p className={cn("mt-0.5 text-small tnum", vague ? "text-warn" : "text-ink-2")}>
                    {when(c, tz)}
                    {c.lateDueAt && ` · late until ${fmtDate(c.lateDueAt, tz)}`}
                  </p>
                  <blockquote className="mt-1.5 border-l-2 border-line-strong pl-2.5 text-small leading-relaxed text-ink-3">
                    {c.evidence.length > 280 ? `${c.evidence.slice(0, 280)}…` : c.evidence}
                    {c.page ? ` — page ${c.page}` : ""}
                  </blockquote>
                  <p className="mt-1 text-meta">
                    <span className={act.tone}>{act.label}</span>
                    <span className="text-ink-3">
                      {" "}
                      · {Math.round(c.confidence * 100)}% sure{c.extractor === "ai" ? " · suggested by AI" : ""}
                      {c.edited ? " · edited by you" : ""}
                    </span>
                  </p>
                  {item.previewNote && <p className="mt-0.5 text-meta text-ink-3">{item.previewNote}</p>}
                  {c.warnings.length > 0 && <p className="mt-0.5 text-meta text-warn">{c.warnings.join(" ")}</p>}
                  {item.resultTaskId && (
                    <Link href={`/tasks?task=${item.resultTaskId}`} className="mt-1 inline-block text-meta text-accent-text hover:underline">
                      Open the task
                    </Link>
                  )}
                </div>
                {open && (
                  <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
                    Edit
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {open && items.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+64px)] z-20 flex justify-center px-4 lg:bottom-5 lg:pl-[236px]">
          <div className="pointer-events-auto flex items-center gap-4 rounded-panel border border-line bg-surface py-2 pl-4 pr-2 shadow-pop">
            <span className="text-small text-ink-2 tnum">
              {accepted} of {items.length} included
            </span>
            <Button variant="primary" loading={busy} onClick={commit} disabled={accepted === 0}>
              Add {accepted} to my tasks
            </Button>
          </div>
        </div>
      )}
      <Dialog open={!!editing} onClose={() => setEditing(null)} title="Edit before adding">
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
      </Dialog>
    </div>
  );
}
