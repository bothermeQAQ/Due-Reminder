"use client";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import type { StaffInstitutionDTO } from "@/lib/chat-types";
import { Button, Dialog, Empty, ErrorText, Field, Input, Select, LoadError, Skeleton, StatusLine, useToast } from "@/components/ui";

function SchoolDialog({ school, open, onClose, onSaved }: { school: StaffInstitutionDTO | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(school?.name ?? "");
  const [domains, setDomains] = useState(school?.emailDomains.join(", ") ?? "");
  const [canvasHost, setCanvasHost] = useState(school?.canvasHost ?? "");
  const [status, setStatus] = useState<"active" | "archived">(school?.status ?? "active");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), emailDomains: domains.split(/[\s,]+/).filter(Boolean), canvasHost: canvasHost.trim() || null, status };
    try {
      if (school) await api(`/api/admin/chats/schools/${school.id}`, { method: "PATCH", json: body });
      else await api("/api/admin/chats/schools", { method: "POST", json: body });
      onSaved();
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
      title={school ? school.name : "Add school"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={busy} disabled={name.trim().length < 2 || !domains.trim()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} data-autofocus />}</Field>
        <Field label="Student email domains" hint="Exact domains, separated by commas. Only verified addresses on these domains can ask to join.">
          {(id) => <Input id={id} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="ucsd.edu" />}
        </Field>
        <Field label="Canvas host (optional)">{(id) => <Input id={id} value={canvasHost} onChange={(e) => setCanvasHost(e.target.value)} placeholder="canvas.ucsd.edu" />}</Field>
        {school && (
          <Field label="Status">
            {(id) => (
              <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as "active" | "archived")} className="w-full">
                <option value="active">Active</option>
                <option value="archived">Archived</option>
              </Select>
            )}
          </Field>
        )}
        <ErrorText error={error} />
      </div>
    </Dialog>
  );
}

export default function SchoolsPage() {
  const toast = useToast();
  const { data, error, mutate } = useApi<{ schools: StaffInstitutionDTO[] }>("/api/admin/chats/schools");
  const [editing, setEditing] = useState<StaffInstitutionDTO | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <div className="mb-5 flex justify-end">
        <Button variant="primary" onClick={() => setAdding(true)}>
          Add school
        </Button>
      </div>
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={3} />}
      {data && data.schools.length === 0 && <Empty>No schools</Empty>}
      <ul>
        {data?.schools.map((s) => (
          <li key={s.id}>
            <button type="button" onClick={() => setEditing(s)} className="-mx-2 flex w-full items-center gap-4 rounded-control px-2 py-2.5 text-left hover:bg-subtle">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-ink">{s.name}</p>
                <p className="truncate text-meta text-ink-3">
                  {s.emailDomains.join(", ")} · {s.rooms} {s.rooms === 1 ? "chat" : "chats"}
                  {s.canvasHost ? ` · ${s.canvasHost}` : ""}
                </p>
              </div>
              {s.status === "archived" && <StatusLine tone="off">Archived</StatusLine>}
            </button>
          </li>
        ))}
      </ul>
      {(adding || editing) && (
        <SchoolDialog
          key={editing?.id ?? "new"}
          school={editing}
          open
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
          onSaved={() => {
            toast("Saved");
            void mutate();
          }}
        />
      )}
    </div>
  );
}
