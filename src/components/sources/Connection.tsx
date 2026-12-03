"use client";
import { useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { fmtDate, relative } from "@/lib/format";
import type { IntegrationDTO } from "@/lib/types";
import { Button, Dialog, ErrorText, Field, Input, Menu, StatusLine, Switch, Textarea, cn, useToast } from "@/components/ui";

/** Plain-language state of one connection (never "Connected" unless the last sync worked). */
export function connectionState(c: IntegrationDTO): { tone: "ok" | "warn" | "error" | "off" | "info"; text: string } {
  if (c.status === "syncing") return { tone: "info", text: "Syncing now…" };
  if (c.status === "authorization_required") return { tone: "error", text: "Needs you to sign in again" };
  // For a link, "setup" is on the student's side: the page or sheet isn't public, or the address is blocked.
  if (c.status === "configuration_required") return c.kind === "web" ? { tone: "warn", text: "Can’t open this link" } : { tone: "off", text: "Needs setup on the server" };
  if (c.status === "error") return { tone: "error", text: c.lastSyncedAt ? `Couldn’t sync · last worked ${relative(c.lastSyncedAt)}` : "Couldn’t sync yet" };
  if (c.kind === "web" && !c.config.reviewed) return { tone: "info", text: "Waiting for your first review" };
  if (c.lastSyncStatus === "ok" && c.lastSyncedAt) return { tone: "ok", text: `Working · synced ${relative(c.lastSyncedAt)}` };
  if (c.lastSyncedAt) return { tone: "warn", text: `Synced ${relative(c.lastSyncedAt)} with a problem` };
  return { tone: "off", text: "Not synced yet" };
}

function stats(s: Record<string, number>) {
  return [
    s.found !== undefined && `${s.found} found`,
    s.created && `${s.created} new`,
    s.updated && `${s.updated} updated`,
    s.removed && `${s.removed} removed`,
    s.conflicts && `${s.conflicts} disagreements`,
    s.toReview && `${s.toReview} to review`,
    s.messagesProcessed !== undefined && `${s.messagesProcessed} emails read`,
    s.changedPages !== undefined && `${s.changedPages} of ${s.pages} pages changed`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function GmailFiltersForm({ conn, onClose }: { conn: IntegrationDTO; onClose: () => void }) {
  const f = (conn.config.filters ?? {}) as { senders?: string[]; courses?: string[]; labels?: string[]; lookbackDays?: number; keywords?: boolean };
  const [senders, setSenders] = useState((f.senders ?? []).join("\n"));
  const [courses, setCourses] = useState((f.courses ?? []).join("\n"));
  const [labels, setLabels] = useState((f.labels ?? []).join("\n"));
  const [days, setDays] = useState(f.lookbackDays ?? 30);
  const [keywords, setKeywords] = useState(f.keywords ?? false);
  const [err, setErr] = useState<unknown>(null);
  const split = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api(`/api/integrations/${conn.id}`, { method: "PATCH", json: { gmailFilters: { senders: split(senders), courses: split(courses), labels: split(labels), lookbackDays: Number(days), keywords } } });
          await refreshAll();
          onClose();
        } catch (e2) {
          setErr(e2);
        }
      }}
    >
      <p className="text-small text-ink-2">Gmail runs these filters on Google’s side. Due Reminder never lists or reads anything else in your mailbox.</p>
      <Field label="Senders" hint="One per line — domains or addresses">
        {(id) => <Textarea id={id} rows={4} value={senders} onChange={(e) => setSenders(e.target.value)} />}
      </Field>
      <Field label="Course codes" hint="Emails that mention these">
        {(id) => <Textarea id={id} rows={2} value={courses} onChange={(e) => setCourses(e.target.value)} placeholder="One per line, as your school writes them" />}
      </Field>
      <Field label="Gmail labels" hint="Optional — only these labels">
        {(id) => <Textarea id={id} rows={2} value={labels} onChange={(e) => setLabels(e.target.value)} />}
      </Field>
      <Field label="First sync looks back (days)">{(id) => <Input id={id} type="number" min={1} max={180} value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-28" />}</Field>
      <Switch checked={keywords} onChange={setKeywords} label="Also match deadline words from .edu senders" description="Off by default: it can pull in unrelated university mail." />
      <ErrorText error={err} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          Save filters
        </Button>
      </div>
    </form>
  );
}

export function Connection({ conn, tz, onReconnect }: { conn: IntegrationDTO; tz: string; onReconnect?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [filters, setFilters] = useState(false);
  const [disconnect, setDisconnect] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const [log, setLog] = useState<null | { runs: Array<{ id: string; status: string; startedAt: string; error: string | null; stats: Record<string, number> }>; messages: Array<{ subject: string; sender: string; classification: string; itemsFound: number; sentAt: string }> }>(null);
  const st = connectionState(conn);

  const sync = async () => {
    setBusy(true);
    try {
      const r = await api<{ status: string; error?: string; stats: Record<string, number> }>(`/api/integrations/${conn.id}/sync`, { method: "POST" });
      if (r.status === "ok") toast(`Synced — ${stats(r.stats) || "no changes"}`);
      else toast.error(r.error ?? "Sync failed");
      await refreshAll();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="border-b border-line py-3 last:border-0">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium text-ink">{conn.label}</p>
          {conn.target && <p className="truncate text-meta text-ink-3">{conn.target}</p>}
          <div className="mt-1">
            <StatusLine tone={st.tone}>{st.text}</StatusLine>
          </div>
          <p className="mt-0.5 text-meta text-ink-3 tnum">
            {conn.lastRun?.status === "ok" && stats(conn.lastRun.stats)}
            {conn.autoSync && conn.nextSyncAt && ` · next sync ${relative(conn.nextSyncAt)}`}
            {!conn.autoSync && " · automatic sync off"}
          </p>
          {conn.lastError && <p className={cn("mt-1 text-small", conn.status === "connected" ? "text-warn" : "text-danger")}>{conn.lastError}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {conn.status === "authorization_required" && onReconnect ? (
            <Button size="sm" variant="primary" onClick={onReconnect}>
              Sign in again
            </Button>
          ) : (
            <Button size="sm" onClick={sync} loading={busy}>
              Sync now
            </Button>
          )}
          <Menu
            label={`${conn.label} options`}
            items={[
              { label: conn.autoSync ? "Turn off automatic sync" : "Turn on automatic sync", onSelect: async () => (await api(`/api/integrations/${conn.id}`, { method: "PATCH", json: { autoSync: !conn.autoSync } }), refreshAll()) },
              ...(conn.kind === "gmail" ? [{ label: "Filters…", onSelect: () => setFilters(true) }] : []),
              ...(conn.kind === "canvas_ics" ? [{ label: conn.config.includeAllEvents ? "Skip non-deadline events" : "Include all calendar events", onSelect: async () => (await api(`/api/integrations/${conn.id}`, { method: "PATCH", json: { includeAllEvents: !conn.config.includeAllEvents } }), refreshAll()) }] : []),
              { label: "Activity", onSelect: async () => setLog(await api(`/api/integrations/${conn.id}/log`)) },
              "divider",
              { label: "Disconnect…", danger: true, onSelect: () => setDisconnect(true) },
            ]}
            trigger={(p) => (
              <Button size="sm" variant="ghost" {...p}>
                More
              </Button>
            )}
          />
        </div>
      </div>

      <Dialog open={filters} onClose={() => setFilters(false)} title="Gmail filters">
        <GmailFiltersForm conn={conn} onClose={() => setFilters(false)} />
      </Dialog>

      <Dialog
        open={disconnect}
        onClose={() => setDisconnect(false)}
        title={`Disconnect ${conn.label}?`}
        description={conn.kind === "gmail" ? "Due Reminder will also revoke its Google access." : "Automatic syncing stops. You can connect again at any time."}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDisconnect(false)}>
              Cancel
            </Button>
            <Button
              variant={deleteData ? "danger" : "primary"}
              onClick={async () => {
                try {
                  const r = await api<{ revoked: boolean; deletedTasks: number }>(`/api/integrations/${conn.id}${deleteData ? "?deleteData=1" : ""}`, { method: "DELETE" });
                  setDisconnect(false);
                  toast(`Disconnected${r.revoked ? " and revoked Google access" : ""}${r.deletedTasks ? ` · ${r.deletedTasks} task${r.deletedTasks > 1 ? "s" : ""} deleted` : " · your tasks were kept"}`);
                  await refreshAll();
                } catch (e) {
                  toast.error(e);
                }
              }}
            >
              {deleteData ? "Disconnect and delete" : "Disconnect, keep my tasks"}
            </Button>
          </>
        }
      >
        <fieldset className="space-y-2">
          <legend className="sr-only">What happens to the tasks</legend>
          <label className={cn("flex cursor-pointer gap-3 rounded-control border p-3", !deleteData ? "border-accent bg-accent-soft" : "border-line")}>
            <input type="radio" name="dd" checked={!deleteData} onChange={() => setDeleteData(false)} className="mt-1 accent-[var(--accent)]" />
            <span>
              <span className="block text-body font-medium text-ink">Keep my tasks</span>
              <span className="block text-small text-ink-2">Everything already imported stays, including what you marked done.</span>
            </span>
          </label>
          <label className={cn("flex cursor-pointer gap-3 rounded-control border p-3", deleteData ? "border-danger bg-danger-soft" : "border-line")}>
            <input type="radio" name="dd" checked={deleteData} onChange={() => setDeleteData(true)} className="mt-1 accent-[var(--danger)]" />
            <span>
              <span className="block text-body font-medium text-ink">Also delete tasks that came only from this source</span>
              <span className="block text-small text-ink-2">Tasks that another source also knows about are kept.</span>
            </span>
          </label>
        </fieldset>
      </Dialog>

      <Dialog open={!!log} onClose={() => setLog(null)} title={`Activity · ${conn.label}`} size="lg">
        {log && (
          <div className="space-y-5">
            <section>
              <h3 className="mb-1 text-small font-semibold text-ink">Recent syncs</h3>
              <ul className="divide-y divide-line">
                {log.runs.length === 0 && <li className="py-2 text-small text-ink-3">No syncs yet.</li>}
                {log.runs.map((r) => (
                  <li key={r.id} className="flex gap-3 py-2 text-small">
                    <span className={cn("w-16 shrink-0 font-medium", r.status === "ok" ? "text-accent-text" : r.status === "running" ? "text-exam" : "text-danger")}>{r.status === "ok" ? "Worked" : r.status === "running" ? "Running" : "Failed"}</span>
                    <span className="w-40 shrink-0 text-ink-3 tnum">{fmtDate(r.startedAt, tz)}</span>
                    <span className="min-w-0 text-ink-2">{r.error ?? (stats(r.stats) || "no changes")}</span>
                  </li>
                ))}
              </ul>
            </section>
            {log.messages.length > 0 && (
              <section>
                <h3 className="mb-1 text-small font-semibold text-ink">Emails read (subject and sender only are kept)</h3>
                <ul className="divide-y divide-line">
                  {log.messages.map((m, i) => (
                    <li key={i} className="py-2 text-small">
                      <span className="text-ink">{m.subject || "(no subject)"}</span>
                      <span className="text-ink-3">
                        {" "}
                        · {m.sender} · {m.classification.replace(/_/g, " ")} · {m.itemsFound} item{m.itemsFound === 1 ? "" : "s"}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </Dialog>
    </li>
  );
}
