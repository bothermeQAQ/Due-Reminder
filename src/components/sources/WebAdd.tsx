"use client";
import { useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { Button, ErrorText, Field, Input, useToast } from "@/components/ui";

export function WebAdd({ onBatch, onBusy }: { onBatch?: (id: string) => void; onBusy?: (busy: boolean) => void }) {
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
          const r = await api<{ batchId: string | null }>("/api/integrations/web", { method: "POST", json: { url, courseCode: code || null } });
          setUrl("");
          await refreshAll();
          toast(r.batchId ? "Page read — review what was found" : "Added. No deadlines found on it yet.");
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
      <div className="flex flex-wrap items-center gap-2 text-small">
        <span>Fall 2026 course sites</span>
        {[
          ["DSC 180A", "https://dsc-capstone.org/2026-27/"],
          ["DSC 190", "https://github.com/dsc-courses/dsc190-tools-2026-fa"],
        ].map(([course, address]) => (
          <Button key={course} type="button" variant="ghost" size="sm" onClick={() => { setUrl(address); setCode(course); }}>
            {course}
          </Button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_140px_auto] sm:items-end">
        <Field label="Public page or GitHub repository">{(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/dsc-courses/dsc190-tools-2026-fa" spellCheck={false} />}</Field>
        <Field label="Course (optional)">{(id) => <Input id={id} value={code} onChange={(e) => setCode(e.target.value)} placeholder="DSC 190" />}</Field>
        <Button type="submit" variant="primary" loading={busy} disabled={url.trim().length < 8}>
          Add
        </Button>
      </div>
      <ErrorText error={err} />
    </form>
  );
}
