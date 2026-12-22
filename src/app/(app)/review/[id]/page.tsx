"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { useRef, useState } from "react";
import { ApiClientError, api, refreshAll, useApi } from "@/lib/api";
import { DATE_STATUS_LABEL, fmtDate, isoToLocalInput, editedDeadlineIso, reviewWarnings, SOURCE_NAMES, TYPE_LABELS } from "@/lib/format";
import { isEvent, isExamLike } from "@/lib/task-rules";
import type { ImportBatchDTO, ImportItemDTO, TaskType } from "@/lib/types";
import { Button, Dialog, Empty, ErrorText, Field, Input, LinkButton, LoadError, Note, PageTitle, Select, Skeleton, cn, useToast } from "@/components/ui";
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

/** A date with no time is named by its day where the source is; a stated time is shown where the student is. */
const zoneOf = (c: ImportItemDTO["candidate"], tz: string, allDay: boolean) => (allDay && c.timezone ? c.timezone : tz);

/** An exam's stated time, else the deadline, else the day or the week the source gives: never a time it doesn't state. */
function when(c: ImportItemDTO["candidate"], tz: string) {
  const exam = ["exam", "midterm", "final", "quiz"].includes(c.type) || isEvent(c);
  if (exam && c.startAt && !c.allDay) return `${fmtDate(c.startAt, tz)}${c.endAt ? `–${DateTime.fromISO(c.endAt, { zone: tz }).toFormat("h:mm a")}` : ""}`;
  if (c.dueAt) return `Due ${fmtDate(c.dueAt, zoneOf(c, tz, c.allDay), { allDay: c.allDay })}${c.allDay ? " (no time given)" : ""}`;
  if (c.startAt) {
    const first = fmtDate(c.startAt, zoneOf(c, tz, true), { allDay: true });
    const last = c.endAt ? fmtDate(c.endAt, zoneOf(c, tz, true), { allDay: true }) : first;
    return first === last ? `${first} (no time given)` : `${c.dateText ?? "Window"}: ${first} – ${last}`;
  }
  return c.dateText ?? DATE_STATUS_LABEL[c.dateStatus];
}

type EditFields = Pick<ImportItemDTO["candidate"], "title" | "type" | "courseCode"> & Partial<Pick<ImportItemDTO["candidate"], "dueAt" | "lateDueAt" | "lateAllDay" | "allDay" | "dateStatus">>;

/** A deadline as a day and an optional time, so a date with no time is never shown or saved with one. */
type DayTime = { day: string; time: string };
const toDayTime = (iso: string | null | undefined, tz: string, allDay?: boolean): DayTime => {
  const v = isoToLocalInput(iso, tz);
  return { day: v.slice(0, 10), time: allDay ? "" : v.slice(11) };
};
const sameDayTime = (a: DayTime, b: DayTime) => a.day === b.day && a.time === b.time;

function DayTimeInput({ id, label, disabled, value, onChange }: { id: string; label: string; disabled: boolean; value: DayTime; onChange: (v: DayTime) => void }) {
  return (
    <div className="flex gap-2">
      <Input disabled={disabled} id={id} type="date" className="min-w-0 flex-1" value={value.day} onChange={(e) => onChange({ day: e.target.value, time: e.target.value ? value.time : "" })} />
      <Input disabled={disabled || !value.day} aria-label={`${label} time`} type="time" className="w-36 flex-none" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} />
    </div>
  );
}

function EditItem({ item, tz, busy, onSave, onClose }: {
  item: ImportItemDTO;
  tz: string;
  busy: boolean;
  onSave: (fields: EditFields, onError: (error: unknown) => void) => Promise<void>;
  onClose: () => void;
}) {
  const c = item.candidate;
  const [title, setTitle] = useState(c.title);
  const [type, setType] = useState<TaskType>(c.type);
  const [courseCode, setCourseCode] = useState(c.courseCode ?? "");
  const dueZone = zoneOf(c, tz, c.allDay);
  const lateZone = zoneOf(c, tz, c.lateAllDay);
  const displayedDue = c.dueAt ?? (c.dateStatus !== "week_only" && isExamLike(c) ? c.startAt : null);
  const due0 = toDayTime(displayedDue, dueZone, c.allDay);
  const late0 = toDayTime(c.lateDueAt, lateZone, c.lateAllDay);
  const [due, setDue] = useState(due0);
  const [late, setLate] = useState(late0);
  const [err, setErr] = useState<unknown>(null);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setErr(null);
        void onSave({
          title, type, courseCode: courseCode || null,
          ...(sameDayTime(due, due0) ? {} : { dueAt: editedDeadlineIso(due.day, due.time, tz, c.timezone || tz, isExamLike({ type, startAt: c.startAt })), allDay: !!due.day && !due.time, ...(due.day && { dateStatus: due.time ? "confirmed" : "time_assumed" }) }),
          ...(sameDayTime(late, late0) ? {} : { lateDueAt: editedDeadlineIso(late.day, late.time, tz, c.timezone || tz), lateAllDay: !!late.day && !late.time }),
        }, setErr);
      }}
    >
      <blockquote className="border-l-2 border-line-strong pl-3 text-small leading-relaxed text-ink-2">
        {c.evidence}
        {c.page ? <span className="text-ink-3"> — page {c.page}</span> : null}
      </blockquote>
      <Field label="Title">{(id) => <Input disabled={busy} id={id} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          {(id) => (
            <Select disabled={busy} id={id} value={type} onChange={(e) => setType(e.target.value as TaskType)}>
              {Object.entries(TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Course code">{(id) => <Input disabled={busy} id={id} maxLength={60} value={courseCode} onChange={(e) => setCourseCode(e.target.value)} />}</Field>
        <Field label="Due" hint={zoneOf(c, tz, !due.time).replace(/_/g, " ")} className="col-span-2">
          {(id) => <DayTimeInput id={id} label="Due" disabled={busy} value={due} onChange={setDue} />}
        </Field>
        <Field label="Late deadline" hint="Optional" className="col-span-2">
          {(id) => <DayTimeInput id={id} label="Late deadline" disabled={busy} value={late} onChange={setLate} />}
        </Field>
      </div>
      <ErrorText error={err} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>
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
  const [pending, setPending] = useState<"save" | "commit" | "discard" | null>(null);
  const inFlight = useRef(false);
  const busy = pending !== null;
  const open = b?.status === "pending_review";

  async function runAction(
    action: NonNullable<typeof pending>,
    request: () => Promise<void>,
    onError: (error: unknown) => void = toast.error,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    try {
      await request();
    } catch (err) {
      onError(err);
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  function patchItem(itemId: string, changes: object) {
    return api(`/api/imports/${id}/items/${itemId}`, { method: "PATCH", json: changes });
  }
  const updateDecision = (item: ImportItemDTO, changes: { decision?: "accepted" | "rejected"; mergeInto?: "new" | null }) =>
    runAction("save", async () => {
      await patchItem(item.id, changes);
      await mutate();
    });
  const all = (decision: "accepted" | "rejected") => runAction("save", async () => {
    await api(`/api/imports/${id}/decide-all`, { method: "POST", json: { decision } });
    await mutate();
  });
  const discard = () => runAction("discard", async () => {
    await api(`/api/imports/${id}/discard`, { method: "POST" });
    await refreshAll();
    toast("Discarded");
    router.push("/review");
  });
  const commit = () => runAction("commit", async () => {
    const r = await api<{ stats: Record<string, number> | null }>(`/api/imports/${id}/commit`, { method: "POST" });
    const s = r.stats;
    toast(s ? `Added ${s.created} new, updated ${s.updated}${s.linked + s.unchanged ? `, ${s.linked + s.unchanged} already known` : ""}${s.conflicts ? ` · ${s.conflicts} disagreement${s.conflicts > 1 ? "s" : ""} to decide` : ""}` : "Nothing was selected");
    await refreshAll();
    router.push("/upcoming");
  });

  if (error instanceof ApiClientError && error.status === 404) return <Empty action={<LinkButton href="/review">Review</LinkButton>}>This import isn’t available.</Empty>;
  if (error && !b) return <LoadError error={error} retry={() => mutate()} />;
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
          `${items.length} item${items.length === 1 ? "" : "s"}`,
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
              {/* One item has its own checkbox; all/none is for several. */}
              {items.length > 1 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => all("accepted")}>
                Include all
              </Button>}
              {items.length > 1 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => all("rejected")}>
                Include none
              </Button>}
              <Button size="sm" variant="danger" disabled={busy} loading={pending === "discard"} onClick={discard}>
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
        <Empty>No deadlines found</Empty>
      ) : (
        <ul className="border-t border-line">
          {items.map((item) => {
            const c = item.candidate;
            const dateLine = when(c, tz);
            const warnings = reviewWarnings(dateLine, c.warnings);
            const act = ACTION[item.previewAction ?? "create"] ?? ACTION.create;
            const on = item.decision === "accepted";
            const showAction = on && b.status !== "discarded";
            const vague = c.dateStatus === "week_only" || c.dateStatus === "tbd" || c.dateStatus === "derived";
            return (
              <li key={item.id} className={cn("flex gap-3 border-b border-line py-3.5", !on && open && "opacity-70")}>
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]" disabled={!open || busy} checked={on} onChange={(e) => updateDecision(item, { decision: e.target.checked ? "accepted" : "rejected" })} aria-label={`Include ${c.title}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-body font-medium text-ink">{c.title}</span>
                    <span className="text-meta text-ink-3">
                      {c.courseCode ?? "no course"} · {TYPE_LABELS[c.type]}
                    </span>
                  </div>
                  <p className={cn("mt-0.5 text-small tnum", vague ? "text-warn" : "text-ink-2")}>
                    {dateLine}
                    {c.lateDueAt && ` · late until ${fmtDate(c.lateDueAt, zoneOf(c, tz, c.lateAllDay), { allDay: c.lateAllDay })}`}
                  </p>
                  <blockquote className="mt-1.5 border-l-2 border-line-strong pl-2.5 text-small leading-relaxed text-ink-3">
                    {c.evidence.length > 280 ? `${c.evidence.slice(0, 280)}…` : c.evidence}
                    {c.page ? ` — page ${c.page}` : ""}
                  </blockquote>
                  <p className="mt-1 text-meta">
                    <span className={showAction ? act.tone : "text-ink-3"}>{showAction ? act.label : "Not included"}</span>
                    <span className="text-ink-3">
                      {" "}
                      · {Math.round(c.confidence * 100)}% sure
                      {c.edited ? " · edited by you" : ""}
                    </span>
                  </p>
                  {showAction && item.previewNote && <p className="mt-0.5 text-meta text-ink-3">{item.previewNote}</p>}
                  {open && on && item.keepSeparate && item.previewAction === "create" && <p className="text-small text-accent-text">Will be added as a separate task.</p>}
                  {open && on && (item.canSeparate || item.keepSeparate) && (
                    <Button size="sm" disabled={busy} onClick={() => updateDecision(item, { mergeInto: item.keepSeparate ? null : "new" })}>
                      {item.keepSeparate ? "Use suggested match" : "Keep as two tasks"}
                    </Button>
                  )}
                  {warnings.length > 0 && <p className="mt-0.5 text-meta text-warn">{warnings.join(" ")}</p>}
                  {item.resultTaskId && (
                    <Link href={`/tasks?task=${item.resultTaskId}`} className="mt-1 inline-block text-meta text-accent-text hover:underline">
                      Open the task
                    </Link>
                  )}
                </div>
                {open && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(item)}>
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
            {items.length > 1 && <span className="text-small text-ink-2 tnum">
              {accepted} of {items.length} included
            </span>}
            <Button variant="primary" loading={pending === "commit"} onClick={commit} disabled={busy || accepted === 0}>
              Add {accepted} to my tasks
            </Button>
          </div>
        </div>
      )}
      <Dialog open={!!editing} onClose={() => { if (!inFlight.current) setEditing(null); }} title="Edit before adding">
        {editing && (
          <EditItem
            item={editing}
            tz={tz}
            busy={busy}
            onSave={(fields, onError) => runAction("save", async () => {
              await patchItem(editing.id, { ...fields, decision: "accepted" });
              await mutate();
              setEditing(null);
            }, onError)}
            onClose={() => setEditing(null)}
          />
        )}
      </Dialog>
    </div>
  );
}
