"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import { Button, Dialog, ErrorText, Field, Textarea, useToast } from "@/components/ui";

/** A short message to the chat's moderators: questions about a request, a removal or a decision. */
export function ContactDialog({ roomId, open, onClose }: { roomId: string; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/chats/${roomId}/contact`, { method: "POST", json: { note: note.trim() } });
      setNote("");
      onClose();
      toast("Sent to moderators");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Contact moderators"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={send} loading={busy} disabled={note.trim().length < 5}>
            Send
          </Button>
        </>
      }
    >
      <Field label="Message" hint="Don’t include passwords, ID numbers or grades.">
        {(id) => <Textarea id={id} rows={4} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} data-autofocus />}
      </Field>
      <ErrorText error={error} className="mt-2" />
    </Dialog>
  );
}
