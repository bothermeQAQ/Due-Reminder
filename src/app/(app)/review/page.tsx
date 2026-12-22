"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api, refreshAll, useApi } from "@/lib/api";
import { fmtChangeValue, fmtDate, relative, SOURCE_NAMES } from "@/lib/format";
import type { ConflictDTO, ImportBatchDTO } from "@/lib/types";
import { Button, Empty, LoadError, PageTitle, SectionHeading, Skeleton, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useInspector } from "@/components/app/Inspector";
import { isImportKind } from "@/lib/import-kinds";
import { ImportPanel } from "@/components/sources/ImportPanel";

function ReviewInner() {
  const sp = useSearchParams();
  const { tz, user } = useAppData();
  const inspector = useInspector();
  const toast = useToast();
  const kind = sp.get("import") ?? "";
  const [showImport, setShowImport] = useState(!!kind);
  const { data: batches, error, mutate } = useApi<ImportBatchDTO[]>("/api/imports");
  const { data: conflicts, mutate: reloadConflicts } = useApi<ConflictDTO[]>("/api/conflicts");
  const pending = (batches ?? []).filter((b) => b.status === "pending_review");
  const done = (batches ?? []).filter((b) => b.status !== "pending_review");
  const openConflicts = (conflicts ?? []).filter((c) => c.status === "pending");

  const resolve = async (c: ConflictDTO, accept: boolean) => {
    try {
      await api(`/api/conflicts/${c.id}`, { method: "POST", json: { accept } });
      await refreshAll();
      toast(accept ? "Updated to the new value" : "Kept the current value");
    } catch (e) {
      toast.error(e);
      if (e instanceof ApiClientError && e.status === 409) await reloadConflicts();
    }
  };

  return (
    <div className="mx-auto max-w-[760px]">
      <PageTitle
        title="Review"
        actions={
          !showImport && (
            <Button variant="primary" onClick={() => setShowImport(true)}>
              Import deadlines
            </Button>
          )
        }
      />
      {showImport && (
        <section className="mb-10 border-b border-line pb-8">
          <h2 className="mb-3 text-body font-semibold text-ink">Import</h2>
          <ImportPanel key={kind} defaultKind={isImportKind(kind) ? kind : "auto"} pasteFirst={sp.get("paste") === "1"} samples={user.isDemo} />
        </section>
      )}
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!batches && !error && <Skeleton rows={4} />}

      {openConflicts.length > 0 && (
        <section className="mb-8">
          <SectionHeading count={openConflicts.length} tone="warn">
            Sources disagree
          </SectionHeading>
          <ul>
            {openConflicts.map((c) => (
              <li key={c.id} className="border-b border-line py-3">
                <button type="button" className="text-left text-body font-medium text-ink hover:underline" onClick={() => inspector.open(c.taskId)}>
                  {c.taskTitle ?? "Task"}
                </button>
                <p className="mt-0.5 text-small text-ink-2 tnum">
                  Now {fmtChangeValue(c.field, c.currentValue, tz, c.currentAllDay, c.timezone)} · {SOURCE_NAMES[c.sourceType ?? ""] ?? "another source"} says {fmtChangeValue(c.field, c.proposedValue, tz, c.proposedAllDay, c.timezone)}
                </p>
                {c.evidence && <p className="mt-0.5 text-small text-ink-3">“{c.evidence}”</p>}
                <p className="mt-0.5 text-meta text-ink-3">{c.reason}</p>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="primary" onClick={() => resolve(c, true)}>
                    Use the new value
                  </Button>
                  <Button size="sm" onClick={() => resolve(c, false)}>
                    Keep current
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {batches && (
        <>
          {batches.length > 0 && (
            <section className="mb-8">
              <SectionHeading count={pending.length}>Waiting for you</SectionHeading>
              {pending.length === 0 ? (
                <p className="py-4 text-small text-ink-3">Nothing to review</p>
              ) : (
                <ul>
                  {pending.map((b) => (
                    <li key={b.id} className="border-b border-line">
                      <Link href={`/review/${b.id}`} className="flex items-baseline gap-4 py-3 hover:bg-subtle/70">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body text-ink">{b.label}</span>
                          <span className="block text-meta text-ink-3">
                            {SOURCE_NAMES[b.sourceType] ?? b.sourceType} · {relative(b.createdAt)}
                          </span>
                        </span>
                        <span className="shrink-0 text-small text-ink-2 tnum">
                          {b.counts.total} item{b.counts.total === 1 ? "" : "s"}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {done.length > 0 && (
            <section>
              <SectionHeading count={done.length}>Earlier imports</SectionHeading>
              <ul>
                {done.slice(0, 20).map((b) => (
                  <li key={b.id} className="border-b border-line">
                    <Link href={`/review/${b.id}`} className="flex items-baseline gap-4 py-2.5 hover:bg-subtle/70">
                      <span className="min-w-0 flex-1 truncate text-body text-ink-2">{b.label}</span>
                      <span className="shrink-0 text-meta text-ink-3 tnum">
                        {b.status === "committed" ? `imported ${fmtDate(b.committedAt, tz, { allDay: true })} · ${b.counts.accepted} added` : "discarded"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {batches.length === 0 && !showImport && <Empty>Nothing to review</Empty>}
        </>
      )}
    </div>
  );
}

export default function ReviewPage() {
  return (
    <ReviewInner />
  );
}
