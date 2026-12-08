"use client";
import { useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { Button, ErrorText, Field, Input, useToast } from "@/components/ui";
import { importResultText, type ImportCounts } from "@/lib/import-result";

export function WebAdd({ sheet, onBatch, onBusy }: { sheet?: boolean; onBatch?: (id: string) => void; onBusy?: (busy: boolean) => void }) {
  const toast = useToast();
  const [results, setResults] = useState<{ source: string; message: string; titles: string[] }[]>([]);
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
          const r = await api<ImportCounts & { integration: { label: string }; taskTitles?: string[]; batchId: string | null; error: string | null }>("/api/integrations/web", { method: "POST", json: { url, courseCode: code || null, ...(sheet ? { sheet: true } : {}) } });
          setUrl("");
          await refreshAll();
          if (onBatch) setResults((old) => [...old, { source: r.integration.label, message: r.error ?? importResultText(r, true), titles: r.taskTitles ?? [] }]);
          else if (r.error) toast.error(r.error);
          else toast(importResultText(r, true));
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
      <div aria-live="polite" className="space-y-2">
        {results.map((result, i) => <div key={i} className="text-small">
          <p>{result.source} · {result.message}</p>
          {result.titles.length > 0 && <details>
            <summary className="cursor-pointer text-accent-text">View tasks ({result.titles.length})</summary>
            <ul className="mt-1 list-inside list-disc">{result.titles.map((title, index) => <li key={index}>{title}</li>)}</ul>
          </details>}
        </div>)}
      </div>
    </form>
  );
}
