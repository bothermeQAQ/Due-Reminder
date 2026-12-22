"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import type { ChatRoomDTO } from "@/lib/chat-types";
import { Button, Checkbox, Dialog, ErrorText, Field, Input } from "@/components/ui";

/** Ask to join a class chat: a display name, an optional section, and the rules. */
export function RequestDialog({ room, open, onClose, onDone, defaultName, courseId }: { room: ChatRoomDTO; open: boolean; onClose: () => void; onDone: (room: ChatRoomDTO) => void; defaultName?: string | null; courseId?: string }) {
  const [name, setName] = useState((room.access.request?.displayName ?? defaultName ?? "").slice(0, 32));
  const [section, setSection] = useState(room.access.request?.section ?? "");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = room.access.canRequest && name.trim().length >= 2 && agreed;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<ChatRoomDTO>(`/api/chats/${room.id}/request`, {
        method: "POST",
        json: { displayName: name.trim(), section: room.section || section.trim() || null, acceptRules: true, rulesVersion: room.rulesVersion, courseId: courseId ?? null },
      });
      onDone(r);
      onClose();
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
      title={`Join ${room.courseCode}`}
      description={`${room.termLabel} · ${room.school}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={busy} disabled={!valid}>
            Request to join
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Display name" hint="Classmates see this name. Moderators also see your school email.">
          {(id) => <Input id={id} value={name} maxLength={32} autoComplete="nickname" onChange={(e) => setName(e.target.value)} data-autofocus />}
        </Field>
        {!room.section && (
          <Field label="Section (optional)">
            {(id) => <Input id={id} value={section} maxLength={24} onChange={(e) => setSection(e.target.value)} className="max-w-[160px]" />}
          </Field>
        )}
        <div>
          <p className="mb-1.5 text-small font-medium text-ink-2">Rules</p>
          <ol className="list-decimal space-y-1 pl-5 text-body text-ink">
            {room.rules.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ol>
        </div>
        <Checkbox checked={agreed} onChange={setAgreed} label="I agree to the rules" />
        <ErrorText error={error} />
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
