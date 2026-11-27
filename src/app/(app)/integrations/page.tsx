"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarClock, CheckCircle2, CircleSlash, ClipboardCheck, FileText, Globe, Mail, RefreshCw, type LucideIcon } from "lucide-react";

const KIND_ICON: Record<string, LucideIcon> = { canvas: CalendarClock, gradescope: ClipboardCheck, gmail: Mail, syllabus: FileText, web: Globe };
const KIND_TONE: Record<string, string> = {
  canvas: "bg-red-50 text-red-600",
  gradescope: "bg-teal-50 text-teal-600",
  gmail: "bg-amber-50 text-amber-600",
  syllabus: "bg-brand-50 text-brand-600",
  web: "bg-slate-100 text-slate-600",
};
import { Suspense, useEffect, useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { fmtDate, relative } from "@/lib/format";
import type { IntegrationCatalogDTO, IntegrationDTO } from "@/lib/types";
import { Badge, Button, ErrorText, Input, Label, ListSkeleton, Modal, Textarea, Toggle, useToast } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";
import { StatusBadge } from "@/components/tasks/badges";

function Stats({ s }: { s: Record<string, number> }) {
  const parts = [
    s.found !== undefined && `${s.found} found`,
    s.created && `${s.created} new`,
    s.updated && `${s.updated} updated`,
    s.removed && `${s.removed} removed`,
    s.conflicts && `${s.conflicts} conflicts`,
    s.toReview && `${s.toReview} to review`,
    s.messagesProcessed !== undefined && `${s.messagesProcessed} emails read`,
    s.changedPages !== undefined && `${s.changedPages}/${s.pages} pages changed`,
  ].filter(Boolean);
  return <span>{parts.join(" · ")}</span>;
}

function GmailFilters({ conn, onClose }: { conn: IntegrationDTO; onClose: () => void }) {
  const f = (conn.config.filters ?? {}) as { senders?: string[]; courses?: string[]; labels?: string[]; lookbackDays?: number; keywords?: boolean };
  const [senders, setSenders] = useState((f.senders ?? []).join("\n"));
  const [courses, setCourses] = useState((f.courses ?? []).join("\n"));
  const [labels, setLabels] = useState((f.labels ?? []).join("\n"));
  const [days, setDays] = useState(f.lookbackDays ?? 30);
  const [keywords, setKeywords] = useState(f.keywords ?? true);
  const [err, setErr] = useState<unknown>(null);
  const split = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const save = async () => {
    try {
      await api(`/api/integrations/${conn.id}`, { method: "PATCH", json: { gmailFilters: { senders: split(senders), courses: split(courses), labels: split(labels), lookbackDays: Number(days), keywords } } });
      await refreshAll();
      onClose();
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <div className="space-y-3 text-sm">
      <p className="text-slate-600">Only messages matching these filters are fetched (Gmail search runs on Google’s side). Nothing else in your mailbox is read.</p>
      <div>
        <Label htmlFor="gf-senders" hint="(one per line; domains or addresses)">Senders</Label>
        <Textarea id="gf-senders" rows={4} value={senders} onChange={(e) => setSenders(e.target.value)} />
      </div>
      <div>
        <Label htmlFor="gf-courses" hint="(emails mentioning these course codes)">Courses</Label>
        <Textarea id="gf-courses" rows={3} value={courses} onChange={(e) => setCourses(e.target.value)} placeholder="DSC 190" />
      </div>
      <div>
        <Label htmlFor="gf-labels" hint="(optional — restrict to these Gmail labels)">Labels</Label>
        <Textarea id="gf-labels" rows={2} value={labels} onChange={(e) => setLabels(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="gf-days">First sync: look back (days)</Label>
          <Input id="gf-days" type="number" min={1} max={180} value={days} onChange={(e) => setDays(Number(e.target.value))} />
        </div>
      </div>
      <Toggle checked={keywords} onChange={setKeywords} label="Also match .edu senders using deadline words (due, extension, exam…)" />
      <ErrorText error={err} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save}>
          Save filters
        </Button>
      </div>
    </div>
  );
}

function Connection({ conn, tz }: { conn: IntegrationDTO; tz: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [filters, setFilters] = useState(false);
  const [log, setLog] = useState<null | { runs: Array<{ id: string; status: string; startedAt: string; error: string | null; stats: Record<string, number> }>; messages: Array<{ subject: string; sender: string; classification: string; itemsFound: number; sentAt: string }> }>(null);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api<{ status: string; error?: string; stats: Record<string, number>; batchId?: string | null }>(`/api/integrations/${conn.id}/sync`, { method: "POST" });
      if (r.status === "ok") toast("ok", `Synced: ${r.stats.created ?? 0} new, ${r.stats.updated ?? 0} updated${r.stats.toReview ? `, ${r.stats.toReview} waiting for review` : ""}`);
      else toast("error", r.error ?? "Sync failed");
      await refreshAll();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    const deleteData = confirm(`Disconnect ${conn.label}.\n\nOK = also delete tasks that came only from this source.\nCancel = keep existing tasks.`);
    if (!confirm(`Disconnect ${conn.label}${deleteData ? " and delete its data" : ""}?`)) return;
    try {
      const r = await api<{ revoked: boolean; deletedTasks: number }>(`/api/integrations/${conn.id}${deleteData ? "?deleteData=1" : ""}`, { method: "DELETE" });
      toast("ok", `Disconnected${r.revoked ? " and revoked Google access" : ""}${r.deletedTasks ? `; ${r.deletedTasks} task(s) deleted` : ""}.`);
      await refreshAll();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const toggleAuto = async (v: boolean) => {
    await api(`/api/integrations/${conn.id}`, { method: "PATCH", json: { autoSync: v } });
    refreshAll();
  };
  return (
    <li className="rounded-md border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{conn.label}</p>
          {conn.target && <p className="truncate text-xs text-slate-500">{conn.target}</p>}
        </div>
        <StatusBadge status={conn.status} />
      </div>
      <p className="mt-1 text-xs text-slate-600">
        {conn.lastSyncedAt ? `Last synced ${relative(conn.lastSyncedAt)} (${fmtDate(conn.lastSyncedAt, tz)})` : "Not synced yet"}
        {conn.lastRun?.status === "ok" && (
          <>
            {" · "}
            <Stats s={conn.lastRun.stats} />
          </>
        )}
        {conn.nextSyncAt && conn.autoSync && ` · next ${relative(conn.nextSyncAt)}`}
      </p>
      {conn.lastError && <p className={`mt-1 text-xs ${conn.status === "connected" ? "text-amber-700" : "text-red-700"}`}>{conn.lastError}</p>}
      {conn.kind === "web" && !conn.config.reviewed && <p className="mt-1 text-xs text-blue-700">First import is waiting in Import &amp; review; after you confirm it, changes sync automatically.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={sync} loading={busy} disabled={conn.status === "authorization_required" && conn.kind === "gmail"}>
          <RefreshCw className="h-3.5 w-3.5" /> Sync now
        </Button>
        {conn.kind === "gmail" && (
          <>
            <Button size="sm" onClick={() => setFilters(true)}>
              Filters
            </Button>
            {conn.status === "authorization_required" && (
              <Button size="sm" variant="primary" onClick={async () => (window.location.href = (await api<{ url: string }>("/api/integrations/gmail/connect", { method: "POST" })).url)}>
                Reconnect
              </Button>
            )}
          </>
        )}
        <Button size="sm" variant="ghost" onClick={async () => setLog(await api(`/api/integrations/${conn.id}/log`))}>
          Activity
        </Button>
        <label className="flex items-center gap-1 text-xs text-slate-600">
          <input type="checkbox" checked={conn.autoSync} onChange={(e) => toggleAuto(e.target.checked)} /> Auto-sync
        </label>
        <Button size="sm" variant="ghost" className="ml-auto text-red-600" onClick={disconnect}>
          Disconnect
        </Button>
      </div>
      <Modal open={filters} onClose={() => setFilters(false)} title="Gmail filters">
        <GmailFilters conn={conn} onClose={() => setFilters(false)} />
      </Modal>
      <Modal open={!!log} onClose={() => setLog(null)} title={`Activity — ${conn.label}`} wide>
        {log && (
          <div className="space-y-4 text-sm">
            <div>
              <h3 className="mb-1 font-semibold">Recent syncs</h3>
              <ul className="divide-y divide-slate-100">
                {log.runs.map((r) => (
                  <li key={r.id} className="py-1.5 text-xs">
                    <Badge color={r.status === "ok" ? "green" : r.status === "running" ? "blue" : "red"}>{r.status}</Badge> {fmtDate(r.startedAt, tz)} — {r.error ?? <Stats s={r.stats} />}
                  </li>
                ))}
              </ul>
            </div>
            {log.messages.length > 0 && (
              <div>
                <h3 className="mb-1 font-semibold">Emails read (metadata only)</h3>
                <ul className="divide-y divide-slate-100">
                  {log.messages.map((m, i) => (
                    <li key={i} className="py-1.5 text-xs">
                      <span className="font-medium">{m.subject || "(no subject)"}</span> — {m.sender} · {m.classification} · {m.itemsFound} item(s)
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Modal>
    </li>
  );
}

function CanvasConnect() {
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [base, setBase] = useState("https://canvas.ucsd.edu");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const run = async (which: string, fn: () => Promise<unknown>) => {
    setBusy(which);
    setErr(null);
    try {
      await fn();
      await refreshAll();
      toast("ok", "Connected and synced.");
      setUrl("");
      setToken("");
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          run("ics", () => api("/api/integrations/canvas-ics", { method: "POST", json: { url } }));
        }}
      >
        <Label htmlFor="cv-ics" hint="— Canvas → Calendar → Calendar Feed (bottom right)">
          Calendar Feed URL
        </Label>
        <div className="flex gap-2">
          <Input id="cv-ics" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://canvas.ucsd.edu/feeds/calendars/user_….ics" />
          <Button type="submit" variant="primary" loading={busy === "ics"} disabled={url.length < 10}>
            Connect
          </Button>
        </div>
        <p className="text-xs text-slate-500">This link is private — it’s stored encrypted and never shown again. Resetting the feed in Canvas invalidates it.</p>
      </form>
      <details className="rounded-md border border-slate-200 p-3">
        <summary className="cursor-pointer text-sm font-medium">REST API access token (if your school allows it)</summary>
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            run("token", () => api("/api/integrations/canvas-token", { method: "POST", json: { baseUrl: base, token } }));
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <Label htmlFor="cv-base">Canvas URL</Label>
              <Input id="cv-base" value={base} onChange={(e) => setBase(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="cv-token">Access token</Label>
              <Input id="cv-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
            </div>
          </div>
          <p className="text-xs text-slate-500">Canvas → Account → Settings → “+ New Access Token”. Many schools disable this for students; if so, use the Calendar Feed. Don’t create a token if your school’s policy forbids it.</p>
          <Button type="submit" loading={busy === "token"} disabled={token.length < 10}>
            Connect with token
          </Button>
        </form>
      </details>
      <ErrorText error={err} />
    </div>
  );
}

function WebConnect() {
  const toast = useToast();
  const router = useRouter();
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
        setErr(null);
        try {
          const r = await api<{ batchId: string | null }>("/api/integrations/web", { method: "POST", json: { url, courseCode: code || null } });
          await refreshAll();
          toast("ok", r.batchId ? "Fetched — review the extracted items." : "Added. No deadlines found yet.");
          if (r.batchId) router.push(`/review/${r.batchId}`);
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[1fr_10rem_auto]">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/dsc-courses/dsc190-tools-2026-fa" aria-label="Website URL" />
        <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Course (optional)" aria-label="Course code" />
        <Button type="submit" variant="primary" loading={busy} disabled={url.length < 8}>
          Add
        </Button>
      </div>
      <ErrorText error={err} />
    </form>
  );
}

function GmailConnect({ available, reason }: { available: boolean; reason?: string }) {
  const [err, setErr] = useState<unknown>(null);
  return (
    <div className="space-y-2">
      <Button
        variant="primary"
        disabled={!available}
        onClick={async () => {
          try {
            window.location.href = (await api<{ url: string }>("/api/integrations/gmail/connect", { method: "POST" })).url;
          } catch (e) {
            setErr(e);
          }
        }}
      >
        Connect Gmail (read-only)
      </Button>
      {!available && reason && <p className="text-xs text-amber-700">{reason}</p>}
      <ErrorText error={err} />
    </div>
  );
}

function Flash() {
  const sp = useSearchParams();
  const toast = useToast();
  useEffect(() => {
    if (sp.get("connected")) toast("ok", `${sp.get("connected") === "gmail" ? "Gmail" : "Canvas"} connected. First sync is running.`);
    if (sp.get("error")) toast("error", sp.get("error")!);
  }, [sp, toast]);
  return null;
}

export default function IntegrationsPage() {
  const tz = useTz();
  const { data: catalog, error } = useApi<IntegrationCatalogDTO[]>("/api/integrations", { refreshInterval: 30_000 });
  return (
    <>
      <Suspense>
        <Flash />
      </Suspense>
      <PageHeader title="Integrations" description="Every data source with its real status. Nothing shows “Connected” unless a working connection exists." />
      {error && <p className="text-red-600">{(error as Error).message}</p>}
      {!catalog && !error && <ListSkeleton rows={6} />}
      <div className="space-y-4">
        {(catalog ?? []).map((c) => {
          const m = (id: string) => c.methods.find((x) => x.id === id);
          const Icon = KIND_ICON[c.kind];
          return (
            <section key={c.kind} id={c.kind} className="scroll-mt-6 rounded-xl bg-white p-4 shadow-card ring-1 ring-slate-200/70 sm:p-5">
              <div className="mb-3 flex items-start gap-3">
                <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${KIND_TONE[c.kind]}`}>
                  <Icon className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[16px] font-semibold text-slate-900">{c.name}</h2>
                    {c.kind === "syllabus" ? (
                      <Badge>Import only</Badge>
                    ) : c.kind === "gradescope" ? (
                      <>
                        <StatusBadge status="unsupported" />
                        <Badge color="blue">Import available</Badge>
                      </>
                    ) : (
                      <StatusBadge status={c.status} />
                    )}
                  </div>
                  <p className="mt-0.5 text-[13px] text-slate-500">{c.summary}</p>
                </div>
              </div>
              <p className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-600">{c.statusDetail}</p>
              {c.connections.length > 0 && (
                <ul className="mb-4 space-y-2">
                  {c.connections.map((conn) => (
                    <Connection key={conn.id} conn={conn} tz={tz} />
                  ))}
                </ul>
              )}
              {c.kind === "canvas" && m("canvas_ics")?.available && <CanvasConnect />}
              {c.kind === "gmail" && c.connections.length === 0 && <GmailConnect available={!!m("gmail_oauth")?.available} reason={m("gmail_oauth")?.unavailableReason} />}
              {c.kind === "web" && <WebConnect />}
              {(c.kind === "syllabus" || c.kind === "gradescope" || (c.kind === "canvas" && !m("canvas_ics")?.available)) && (
                <Link href="/review" className="inline-flex h-9 items-center rounded-md border border-slate-300 px-3.5 text-sm font-medium hover:bg-slate-50">
                  {c.kind === "gradescope" ? "Import saved Gradescope page" : c.kind === "canvas" ? "Upload a sample .ics" : "Upload syllabus"}
                </Link>
              )}
              <details className="mt-4">
                <summary className="cursor-pointer text-xs font-medium text-slate-600">Methods &amp; verification status</summary>
                <ul className="mt-2 space-y-2">
                  {c.methods.map((x) => (
                    <li key={x.id} className="flex gap-2 text-xs">
                      {x.available ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" /> : <CircleSlash className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />}
                      <span>
                        <span className="font-medium text-slate-800">{x.name}</span> — {x.description}
                        <span className="block text-slate-500">
                          {x.verification}
                          {x.unavailableReason ? ` · ${x.unavailableReason}` : ""}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                {c.notes.length > 0 && (
                  <ul className="mt-2 list-disc pl-5 text-xs text-slate-500">
                    {c.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                )}
              </details>
            </section>
          );
        })}
      </div>
    </>
  );
}
