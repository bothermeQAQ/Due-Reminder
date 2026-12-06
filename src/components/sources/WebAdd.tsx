"use client";
import { useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { Button, ErrorText, Field, Input, useToast } from "@/components/ui";

/** What adding a page did: tasks added, and what waits for the student. */
export function addedText(found: number, added: number, toReview: number): string {
  if (!found) return "Added. No deadlines found.";
  if (!added && !toReview) return "Added. Nothing new.";
  return [added && `Added ${added} task${added === 1 ? "" : "s"}`, toReview && `${toReview} to review`].filter(Boolean).join(" · ");
}

export function WebAdd({ sheet, onBatch, onBusy }: { sheet?: boolean; onBatch?: (id: string) => void; onBusy?: (busy: boolean) => void }) {
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        onBusy?.(true);
        setErr(null);
        try {
          const r = await api<{ batchId: string | null; found: number; added: number; toReview: number; error: string | null }>("/api/integrations/web", { method: "POST", json: { url, courseCode: code || null, ...(sheet ? { sheet: true } : {}) } });
          setUrl("");
          await refreshAll();
          if (r.error) toast.error(r.error);
          else toast(addedText(r.found, r.added, r.toReview));
          if (r.batchId && onBatch) onBatch(r.batchId);
          else if (r.batchId) window.location.assign(`/review/${r.batchId}`);
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
          onBusy?.(false);
        }
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[1fr_140px_auto] sm:items-end">
        <Field label={sheet ? "Shared Google Sheet or CSV link" : "Public page or GitHub repository"}>{(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={sheet ? "https://docs.google.com/spreadsheets/d/…" : "https://… or https://github.com/…"} spellCheck={false} />}</Field>
        <Field label="Course (optional)">{(id) => <Input id={id} value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
        <Button type="submit" variant="primary" loading={busy} disabled={url.trim().length < 8}>
          Add
        </Button>
      </div>
      <ErrorText error={err} />
    </form>
  );
}
