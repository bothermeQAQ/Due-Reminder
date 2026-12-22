"use client";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import type { ChatMessageDTO, ChatRulesDTO } from "@/lib/chat-types";
import { Button, Checkbox, Dialog, ErrorText, Field, Textarea, cn, useToast } from "@/components/ui";

export function ReportDialog({ roomId, message, onClose, onBlocked }: { roomId: string; message: ChatMessageDTO | null; onClose: () => void; onBlocked: () => void }) {
  const toast = useToast();
  const { data: rules, error: rulesError, mutate: retry } = useApi<ChatRulesDTO>(message ? "/api/chats/rules" : null, { revalidateOnFocus: false });
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [block, setBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const close = () => {
    setReason(null);
    setNote("");
    setBlock(false);
    setError(null);
    onClose();
  };
  const send = async () => {
    if (!message || !reason || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ blocked: boolean }>(`/api/chats/${roomId}/messages/${message.id}/report`, { method: "POST", json: { reason, note: note.trim() || null, block } });
      toast(result.blocked ? `Reported and blocked ${message.author?.name ?? ""}`.trim() : "Reported");
      if (result.blocked) onBlocked();
      close();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!message}
      onClose={close}
      title="Report message"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={send} loading={busy} disabled={!reason}>
            Report
          </Button>
        </>
      }
    >
      {message && (
        <div className="space-y-4 [overflow-wrap:anywhere]">
          <blockquote className="border-l-2 border-line-strong pl-3 text-body text-ink-2">
            <p className="text-small font-medium text-ink">{message.author?.name}</p>
            <p className="line-clamp-4 whitespace-pre-wrap [overflow-wrap:anywhere]">{message.body}</p>
          </blockquote>
          {rulesError && !rules && (
            <div>
              <ErrorText error={rulesError} />
              <Button variant="ghost" onClick={() => void retry()}>Retry</Button>
            </div>
          )}
          <fieldset className="grid gap-1">
            <legend className="sr-only">Reason</legend>
            {(rules?.reportReasons ?? []).map((r) => (
              <label key={r.id} className={cn("flex cursor-pointer items-center gap-2.5 rounded-control px-2.5 py-2 text-body text-ink hover:bg-subtle pointer-coarse:py-3", reason === r.id && "bg-accent-soft")}>
                <input type="radio" name="report-reason" value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} className="h-4 w-4 accent-[var(--accent)]" />
                {r.label}
              </label>
            ))}
          </fieldset>
          {reason && (
            <Field label="Details (optional)">
              {(id) => <Textarea id={id} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          )}
          {message.author && <Checkbox checked={block} onChange={setBlock} label={`Also block ${message.author.name}`} />}
          <ErrorText error={error} />
        </div>
      )}
    </Dialog>
  );
}
