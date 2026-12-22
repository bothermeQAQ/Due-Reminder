"use client";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import type { StaffHeldDTO, StaffReportDTO } from "@/lib/chat-types";
import { Button, Dialog, Empty, ErrorText, Field, Segmented, Select, SectionHeading, LoadError, Skeleton, Textarea, useToast } from "@/components/ui";
import { Ago, Item, Meta, refreshStaffCounts, roomName } from "@/components/admin/bits";

type MemberAction = "none" | "silence_24h" | "silence_7d" | "remove" | "ban_room";

const MEMBER_ACTIONS: Array<[MemberAction, string]> = [
  ["none", "No action"],
  ["silence_24h", "Pause messages for 24 hours"],
  ["silence_7d", "Pause messages for 7 days"],
  ["remove", "Remove from chat"],
  ["ban_room", "Ban from this chat"],
];

function ResolveDialog({ report, onClose, onDone }: { report: StaffReportDTO | null; onClose: () => void; onDone: () => void }) {
  const [removeMessage, setRemoveMessage] = useState(false);
  const [member, setMember] = useState<MemberAction>("none");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const canRemove = report?.message?.state === "visible" || report?.message?.state === "held";
  const submit = async () => {
    if (!report?.canReview || busy) return;
    setBusy(true);
    setError(null);
    try {
      const action = canRemove && removeMessage ? "remove_message" : "resolve";
      await api(`/api/admin/chats/reports/${report.id}`, { method: "POST", json: { action, member, note: note.trim() || null } });
      setNote("");
      setMember("none");
      onDone();
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!report}
      onClose={onClose}
      title="Take action"
      description={report ? roomName(report.room) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={removeMessage || member !== "none" ? "danger" : "primary"} onClick={submit} loading={busy}>
            {member === "ban_room" ? "Ban from chat" : member === "remove" ? "Remove member" : removeMessage ? "Remove message" : member !== "none" ? "Pause messages" : "Resolve"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {canRemove && (
          <Field label="Message">
            {(id) => (
              <Select id={id} value={removeMessage ? "remove" : "keep"} onChange={(e) => setRemoveMessage(e.target.value === "remove")} className="w-full">
                <option value="remove">Remove it</option>
                <option value="keep">Keep it</option>
              </Select>
            )}
          </Field>
        )}
        {report?.subject?.memberId && (
          <Field label={report.subject.name ?? "Member"}>
            {(id) => (
              <Select id={id} value={member} onChange={(e) => setMember(e.target.value as MemberAction)} className="w-full">
                {MEMBER_ACTIONS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Note (staff only)">{(id) => <Textarea id={id} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        <ErrorText error={error} />
      </div>
    </Dialog>
  );
}

function Quote({ name, body, state }: { name: string | null | undefined; body: string | null | undefined; state?: string }) {
  return (
    <blockquote className="border-l-2 border-line-strong pl-3">
      {name && <p className="text-small font-medium text-ink">{name}</p>}
      {body ? <p className="whitespace-pre-wrap text-body text-ink-2 [overflow-wrap:anywhere]">{body}</p> : <p className="text-small text-ink-3">Text no longer kept</p>}
      {state && state !== "visible" && <p className="text-meta text-ink-3">{state === "held" ? "Hidden until reviewed" : state === "gone" ? "Deleted" : state === "removed" ? "Removed" : "Deleted by its author"}</p>}
    </blockquote>
  );
}

export default function ReportsPage() {
  const toast = useToast();
  const [status, setStatus] = useState<"open" | "closed">("open");
  const reports = useApi<{ reports: StaffReportDTO[] }>(`/api/admin/chats/reports?status=${status}`, { refreshInterval: status === "open" ? 30_000 : 0 });
  const held = useApi<{ messages: StaffHeldDTO[] }>("/api/admin/chats/held", { refreshInterval: 30_000 });
  const [acting, setActing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = () => {
    void reports.mutate();
    void held.mutate();
    refreshStaffCounts();
  };
  const dismiss = async (r: StaffReportDTO) => {
    setBusy(r.id);
    try {
      await api(`/api/admin/chats/reports/${r.id}`, { method: "POST", json: { action: "dismiss" } });
      toast("Dismissed");
      refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };
  const decideHeld = async (m: StaffHeldDTO, action: "release" | "remove") => {
    setBusy(m.id);
    try {
      await api(`/api/admin/chats/held/${m.id}`, { method: "POST", json: { action } });
      toast(action === "release" ? "Released" : "Removed");
      refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const heldList = held.error ? [] : held.data?.messages ?? [];
  const reportList = reports.error ? [] : reports.data?.reports ?? [];
  const selected = reportList.find((r) => r.id === acting && r.canReview && r.status === "open");
  return (
    <div>
      <ErrorText error={held.error} />
      {heldList.length > 0 && (
        <>
          <SectionHeading count={heldList.length} className="pt-0">
            Held for review
          </SectionHeading>
          <ul className="mb-6">
            {heldList.map((m) => (
              <Item key={m.id}>
                <div className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row">
                  <div className="min-w-0 max-w-full flex-1 space-y-1.5">
                    <Meta>
                      <span className="font-medium text-warn">{m.reason}</span> · {roomName(m.room)} · <Ago iso={m.createdAt} />
                    </Meta>
                    <Quote name={m.author.name} body={m.body} />
                  </div>
                  {m.canReview && <div className="flex gap-2">
                    <Button variant="ghost" onClick={() => decideHeld(m, "remove")} disabled={!!busy}>
                      Remove
                    </Button>
                    <Button onClick={() => decideHeld(m, "release")} loading={busy === m.id} disabled={!!busy}>
                      Release
                    </Button>
                  </div>}
                </div>
              </Item>
            ))}
          </ul>
        </>
      )}
      <div className="mb-4 flex items-center gap-3">
        <h2 className="text-small font-semibold text-ink">Reports</h2>
        <Segmented
          size="sm"
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "open", label: "Open" },
            { value: "closed", label: "Closed" },
          ]}
        />
      </div>
      {reports.error && <LoadError error={reports.error} retry={() => reports.mutate()} />}
      {!reports.data && !reports.error && <Skeleton rows={3} />}
      {!reports.error && reports.data && reportList.length === 0 && <Empty>{status === "open" ? "No open reports" : "None"}</Empty>}
      <ul>
        {reportList.map((r) => (
          <Item key={r.id}>
            <div className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row">
              <div className="min-w-0 max-w-full flex-1 space-y-1.5">
                <Meta>
                  <span className="font-medium text-ink">{r.kind === "contact" ? "Message to moderators" : r.reasonLabel}</span>
                  {r.others > 0 && ` · ${r.others + 1} reports`} · {roomName(r.room)} · <Ago iso={r.createdAt} />
                </Meta>
                {r.kind === "message" && <Quote name={r.subject?.name} body={r.message?.body} state={r.message?.state} />}
                {r.note && (
                  <p className="whitespace-pre-wrap text-body text-ink [overflow-wrap:anywhere]">
                    {r.kind === "message" && <span className="text-ink-3">Reporter: </span>}
                    {r.note}
                  </p>
                )}
                <Meta>
                  {r.kind === "contact" ? "From" : "Reported by"} {r.reporter?.name ?? "a former member"}
                  {r.reporter?.reference && <span className="select-all"> · {r.reporter.reference}</span>}
                  {r.subject?.status && r.subject.status !== "active" ? ` · ${r.subject.name ?? "Author"} is ${r.subject.status}` : ""}
                </Meta>
                {r.status !== "open" && (
                  <Meta>
                    {r.status === "dismissed" ? "Dismissed" : "Resolved"} <Ago iso={r.resolvedAt} />
                    {r.resolutionNote ? ` · ${r.resolutionNote}` : ""}
                  </Meta>
                )}
              </div>
              {r.status === "open" && r.canReview && (
                <div className="flex gap-2">
                  <Button variant="ghost" onClick={() => dismiss(r)} disabled={!!busy}>
                    {r.kind === "contact" ? "Close" : "Dismiss"}
                  </Button>
                  <Button onClick={() => setActing(r.id)} disabled={!!busy}>
                    Take action
                  </Button>
                </div>
              )}
            </div>
          </Item>
        ))}
      </ul>
      <ResolveDialog
        key={selected?.id ?? "closed"}
        report={selected ?? null}
        onClose={() => setActing(null)}
        onDone={() => {
          toast("Done");
          refresh();
        }}
      />
    </div>
  );
}
