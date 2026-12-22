"use client";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import type { StaffBanDTO } from "@/lib/chat-types";
import { fmtDate } from "@/lib/format";
import { Button, Dialog, Empty, ErrorText, Field, Input, Select, LoadError, Skeleton, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { Ago } from "@/components/admin/bits";

function BanDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/admin/chats/bans", { method: "POST", json: { email: email.trim(), reason: reason.trim(), days: days ? Number(days) : null } });
      setEmail("");
      setReason("");
      setDays("");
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
      open={open}
      onClose={onClose}
      title="Ban from class chats"
      description="Applies to every chat, and to new accounts with the same address."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={save} loading={busy} disabled={!email.includes("@") || reason.trim().length < 3}>
            Ban
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Email">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} data-autofocus />}</Field>
        <Field label="Reason (staff only)">{(id) => <Input id={id} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}</Field>
        <Field label="Length">
          {(id) => (
            <Select id={id} value={days} onChange={(e) => setDays(e.target.value)} className="w-full">
              <option value="">Until lifted</option>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
              <option value="180">180 days</option>
            </Select>
          )}
        </Field>
        <ErrorText error={error} />
      </div>
    </Dialog>
  );
}

export default function BansPage() {
  const toast = useToast();
  const { tz } = useAppData();
  const { data, error, mutate } = useApi<{ bans: StaffBanDTO[] }>("/api/admin/chats/bans");
  const [adding, setAdding] = useState(false);
  const lift = async (b: StaffBanDTO) => {
    try {
      await api(`/api/admin/chats/bans/${b.id}`, { method: "DELETE" });
      toast("Ban lifted");
      await mutate();
    } catch (e) {
      toast.error(e);
    }
  };
  const active = data?.bans.filter((b) => b.active) ?? [];
  const past = data?.bans.filter((b) => !b.active) ?? [];
  return (
    <div>
      <div className="mb-5 flex justify-end">
        <Button variant="danger" onClick={() => setAdding(true)}>
          Ban an address
        </Button>
      </div>
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={3} />}
      {data && data.bans.length === 0 && <Empty>No bans</Empty>}
      <ul>
        {[...active, ...past].map((b) => (
          <li key={b.id} className="flex items-center gap-4 border-b border-line py-2.5 last:border-0">
            <div className="min-w-0 flex-1">
              <p className={b.active ? "font-medium text-ink" : "text-ink-3"}>{b.email ?? "Deleted account"}</p>
              <p className="truncate text-meta text-ink-3">
                {b.reason} · <Ago iso={b.createdAt} />
                {b.liftedAt ? " · lifted" : b.expiresAt ? ` · until ${fmtDate(b.expiresAt, tz, { withYear: true })}` : ""}
              </p>
            </div>
            {b.active && (
              <Button size="sm" onClick={() => lift(b)}>
                Lift
              </Button>
            )}
          </li>
        ))}
      </ul>
      <BanDialog key={String(adding)} open={adding} onClose={() => setAdding(false)} onDone={() => void mutate()} />
    </div>
  );
}
