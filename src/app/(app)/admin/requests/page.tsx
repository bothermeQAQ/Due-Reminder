"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, useApi } from "@/lib/api";
import type { StaffRequestDTO } from "@/lib/chat-types";
import { DECLINE_REASONS, type DeclineReason } from "@/lib/chat-policy";
import { Button, Dialog, Empty, ErrorText, Field, Segmented, Select, LoadError, Skeleton, Textarea, useToast } from "@/components/ui";
import { useStaffOverview } from "@/components/admin/AdminNav";
import { Ago, Item, Meta, refreshStaffCounts, roomName } from "@/components/admin/bits";

type Status = "pending" | "approved" | "rejected";

function DeclineDialog({ request, onClose, onDone }: { request: StaffRequestDTO | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<DeclineReason>("enrollment_not_confirmed");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (!request?.canReview || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/chats/requests/${request.id}`, { method: "POST", json: { action: "reject", reason, note: note.trim() || null } });
      setNote("");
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
      open={!!request}
      onClose={onClose}
      title={`Decline ${request?.displayName ?? ""}`}
      description={request ? roomName(request.room) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={submit} loading={busy}>
            Decline
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Reason the student sees">
          {(id) => (
            <Select id={id} value={reason} onChange={(e) => setReason(e.target.value as DeclineReason)} className="w-full">
              {Object.entries(DECLINE_REASONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Note to the student (optional)">{(id) => <Textarea id={id} rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        <ErrorText error={error} />
      </div>
    </Dialog>
  );
}

export default function RequestsPage() {
  const toast = useToast();
  const [status, setStatus] = useState<Status>("pending");
  const router = useRouter();
  const roomId = useSearchParams().get("room") ?? "";
  const { data: overview } = useStaffOverview();
  const key = `/api/admin/chats/requests?status=${status}${roomId ? `&roomId=${encodeURIComponent(roomId)}` : ""}`;
  const { data, error, mutate } = useApi<{ requests: StaffRequestDTO[] }>(key, { refreshInterval: status === "pending" ? 30_000 : 0 });
  const [declining, setDeclining] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const approve = async (r: StaffRequestDTO) => {
    if (!r.canReview || r.emailChanged || busy) return;
    setBusy(r.id);
    try {
      await api(`/api/admin/chats/requests/${r.id}`, { method: "POST", json: { action: "approve" } });
      toast(`Approved ${r.displayName}`);
      await mutate();
      refreshStaffCounts();
    } catch (e) {
      toast.error(e);
      await mutate();
    } finally {
      setBusy(null);
    }
  };

  const list = error ? [] : data?.requests ?? [];
  const selected = list.find((r) => r.id === declining && r.canReview && r.status === "pending");
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented<Status>
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "pending", label: "Waiting" },
            { value: "approved", label: "Approved" },
            { value: "rejected", label: "Declined" },
          ]}
        />
        {(overview?.rooms.length ?? 0) > 1 && (
          <Select aria-label="Chat" value={roomId} onChange={(e) => router.replace(e.target.value ? `/admin/requests?room=${e.target.value}` : "/admin/requests")} className="w-auto max-w-[260px]">
            <option value="">All chats</option>
            {overview?.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {roomName(r)}
              </option>
            ))}
          </Select>
        )}
      </div>
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={4} />}
      {!error && data && list.length === 0 && <Empty>{status === "pending" ? "No requests waiting" : "None"}</Empty>}
      <ul>
        {list.map((r) => (
          <Item key={r.id}>
            <div className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row">
              <div className="min-w-0 max-w-full flex-1 space-y-0.5">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-body-lg font-semibold text-ink">{r.displayName}</span>
                  {r.section && <span className="text-small text-ink-2">Section {r.section}</span>}
                  {r.kind === "reverify" && <span className="text-meta font-medium text-warn">Confirming enrollment</span>}
                </p>
                <p className="text-body text-ink-2">
                  <span className="select-all">{r.schoolEmail}</span>
                  {r.emailChanged && <span className="ml-2 text-danger">School email changed</span>}
                </p>
                <Meta>
                  <span className="select-all font-medium tracking-wide text-ink-2">{r.reference}</span> · {roomName(r.room)} · <Ago iso={r.createdAt} />
                </Meta>
                {(r.history.requests > 1 || r.history.declines > 0 || r.history.removed || r.history.left || r.history.bannedFromRoom) && (
                  <Meta>
                    {[
                      r.history.requests > 1 ? `${r.history.requests} requests` : null,
                      r.history.declines ? `${r.history.declines} declined` : null,
                      r.history.removed ? "removed before" : null,
                      r.history.left ? "left before" : null,
                      r.history.bannedFromRoom ? "banned from this chat" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Meta>
                )}
                {r.status !== "pending" && (
                  <Meta>
                    {r.status === "approved" ? "Approved" : "Declined"} <Ago iso={r.decidedAt} />
                    {r.decidedBy ? ` by ${r.decidedBy}` : ""}
                    {r.reason ? ` · ${r.reason}` : ""}
                    {r.note ? ` · ${r.note}` : ""}
                  </Meta>
                )}
              </div>
              {r.status === "pending" && r.canReview && (
                <div className="flex gap-2">
                  <Button variant="ghost" onClick={() => setDeclining(r.id)} disabled={!!busy}>
                    Decline
                  </Button>
                  <Button variant="primary" onClick={() => approve(r)} loading={busy === r.id} disabled={!!busy || r.emailChanged || r.history.bannedFromRoom}>
                    Approve
                  </Button>
                </div>
              )}
            </div>
          </Item>
        ))}
      </ul>
      <DeclineDialog
        key={selected?.id ?? "closed"}
        request={selected ?? null}
        onClose={() => setDeclining(null)}
        onDone={() => {
          toast("Declined");
          void mutate();
          refreshStaffCounts();
        }}
      />
    </div>
  );
}
