"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { DateTime } from "luxon";
import { useEffect, useMemo, useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { eventIso } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { IntegrationCatalogDTO, IntegrationDTO, TaskDTO } from "@/lib/types";
import { Button, ErrorText, Field, Input, LinkButton, PageTitle, Skeleton, StatusLine, cn, useToast } from "@/components/ui";
import { CanvasCalendarLink } from "@/components/sources/CanvasCalendarLink";
import { useAppData } from "@/components/app/AppData";
import { SourceIcon } from "@/components/ui/SourceIcon";
import { WebAdd } from "@/components/sources/WebAdd";
import { Connection } from "@/components/sources/Connection";

function Section({ id, title, state, children }: { id: string; title: string; state: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-b border-line py-6 first:pt-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="flex items-center gap-3 text-[20px] font-semibold tracking-tight text-ink"><SourceIcon source={id === "web" ? "github" : id} />{title}</h2>
        <div>{state}</div>
      </div>
      {children}
    </section>
  );
}

function Steps({ steps }: { steps: React.ReactNode[] }) {
  return (
    <ol className="space-y-1.5 text-small text-ink-2">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-2.5">
          <span className="w-4 shrink-0 text-right font-medium text-ink-3 tnum">{i + 1}.</span>
          <span>{s}</span>
        </li>
      ))}
    </ol>
  );
}

function Disclosure({ summary, children, defaultOpen }: { summary: string; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <details className="group mt-4 border-t border-line pt-3" open={defaultOpen}>
      <summary className="cursor-pointer list-none text-small font-medium text-ink-2 hover:text-ink">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span> {summary}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

function overall(list: IntegrationDTO[]): { tone: "ok" | "warn" | "error" | "off" | "info"; text: string } {
  if (!list.length) return { tone: "off", text: "Not connected" };
  if (list.some((c) => c.status === "authorization_required")) return { tone: "error", text: "Needs you to sign in again" };
  if (list.some((c) => c.status === "error")) return { tone: "error", text: "A connection is failing" };
  if (list.some(c => c.status === "syncing")) return { tone: "info", text: "Syncing" };
  if (list.some(c => c.status === "configuration_required" && c.kind === "web")) return { tone: "warn", text: list.length === 1 ? "Can’t open the link" : "A link can’t be opened" };
  if (list.some(c => c.status !== "connected" || !c.lastSyncedAt)) return { tone: "off", text: "Waiting for sync" };
  return { tone: "ok", text: list.length === 1 ? "Working" : `${list.length} connections working` };
}

function Overall({ list }: { list: IntegrationDTO[] }) {
  const o = overall(list);
  return <StatusLine tone={o.tone}>{o.text}</StatusLine>;
}

/** What a connected Canvas feed actually delivered — for checking a real feed against Canvas itself. */
function CanvasFeedReport({ tz }: { tz: string }) {
  const { data } = useApi<TaskDTO[]>("/api/tasks?status=all&sort=due_asc");
  const now = useNow();
  const r = useMemo(() => {
    const list = (data ?? []).filter((t) => t.sourceTypes.includes("canvas_ics") || t.sourceTypes.includes("canvas_api"));
    if (!list.length) return null;
    const by = new Map<string, number>();
    for (const t of list) by.set(t.course?.code ?? "No course", (by.get(t.course?.code ?? "No course") ?? 0) + 1);
    const dates = list.map((t) => eventIso(t)).filter(Boolean) as string[];
    const removed = list.filter((t) => t.lifecycle === "removed_at_source").length;
    const exams = list.filter((t) => ["exam", "midterm", "final", "quiz"].includes(t.type)).length;
    const fmt = (s: string) => DateTime.fromISO(s, { zone: tz }).toFormat("LLL d, yyyy");
    return { n: list.length, by: [...by.entries()].sort((a, b) => b[1] - a[1]), from: dates[0], to: dates[dates.length - 1], removed, exams, past: dates.filter((d) => Date.parse(d) < now).length };
  }, [data, tz, now]);
  if (!r) return null;
  return (
    <Disclosure summary="Feed summary">
      <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-1.5 text-small">
        <dt className="text-ink-3">Items</dt>
        <dd className="text-ink tnum">
          {r.n} ({r.exams} quizzes/exams, {r.past} already past{r.removed ? `, ${r.removed} removed in Canvas` : ""})
        </dd>
        <dt className="text-ink-3">Courses</dt>
        <dd className="text-ink">{r.by.map(([c, n]) => `${c} (${n})`).join(", ")}</dd>
        <dt className="text-ink-3">Date range</dt>
        <dd className="text-ink tnum">{r.from && r.to ? `${DateTime.fromISO(r.from, { zone: tz }).toFormat("LLL d")} – ${DateTime.fromISO(r.to, { zone: tz }).toFormat("LLL d, yyyy")}` : "—"}</dd>
      </dl>
      <Link href="/tasks?status=all" className="mt-3 inline-block text-meta text-accent-text hover:underline">
        See every item
      </Link>
    </Disclosure>
  );
}

function CanvasConnect({ disabledReason }: { disabledReason?: string }) {
  const toast = useToast();
  const [url, setUrl] = useState("");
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
          await api("/api/integrations/canvas-ics", { method: "POST", json: { url } });
          setUrl("");
          await refreshAll();
          toast("Canvas connected");
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Calendar Feed link" hint="Anyone with this link can read your Canvas calendar. Don’t share it.">
        {(id) => (
          <div className="flex gap-2">
            <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/feeds/calendars/user_….ics" autoComplete="off" spellCheck={false} disabled={!!disabledReason} />
            <Button type="submit" variant="primary" loading={busy} disabled={url.trim().length < 10 || !!disabledReason}>
              Connect
            </Button>
          </div>
        )}
      </Field>
      {disabledReason && <p className="text-small text-ink-3">{disabledReason}</p>}
      <ErrorText error={err} />
    </form>
  );
}

/** `host`: the Canvas address the student's calendar feed already uses, if any. */
function CanvasToken({ host }: { host?: string }) {
  const toast = useToast();
  const [base, setBase] = useState(host ? `https://${host}` : "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await api("/api/integrations/canvas-token", { method: "POST", json: { baseUrl: base, token } });
          setToken("");
          await refreshAll();
          toast("Canvas API connected");
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-small text-ink-2">Canvas → Account → Settings → New Access Token. Not every school allows this.</p>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="Canvas address">{(id) => <Input id={id} value={base} onChange={(e) => setBase(e.target.value)} spellCheck={false} />}</Field>
        <Field label="Access token">{(id) => <Input id={id} type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />}</Field>
        <Button type="submit" loading={busy} disabled={token.length < 10 || base.trim().length < 8}>
          Connect
        </Button>
      </div>
      <ErrorText error={err} />
    </form>
  );
}

function Flash() {
  const sp = useSearchParams();
  const toast = useToast();
  const connected = sp.get("connected");
  const error = sp.get("error");
  useEffect(() => {
    if (connected) toast(`${connected === "gmail" ? "Gmail" : "Canvas"} connected`);
    if (error) toast.error(error);
  }, [connected, error, toast]);
  return null;
}

export default function SourcesPage() {
  const { tz, user } = useAppData();
  const { data: catalog, error } = useApi<IntegrationCatalogDTO[]>("/api/integrations", { refreshInterval: 30_000 });
  const get = (k: string) => catalog?.find((c) => c.kind === k);
  const canvas = get("canvas");
  const gmail = get("gmail");
  const web = get("web");
  const sheets = get("spreadsheet")?.connections ?? [];
  const sites = web?.connections ?? [];
  const method = (c: IntegrationCatalogDTO | undefined, id: string) => c?.methods.find((m) => m.id === id);
  const connectGmail = async () => {
    window.location.assign((await api<{ url: string }>("/api/integrations/gmail/connect", { method: "POST" })).url);
  };

  return (
    <div className="mx-auto max-w-[760px]">
      <Flash />
      <PageTitle title="Sources" />
      {error && <p className="text-danger">{(error as Error).message}</p>}
      {!catalog && !error && <Skeleton rows={6} />}
      {catalog && (
        <>
          <Section id="canvas" title="Canvas" state={<Overall list={canvas!.connections} />}>
            {canvas!.connections.length > 0 && (
              <ul className="mb-2 border-y border-line">
                {canvas!.connections.map((c) => (
                  <Connection key={c.id} conn={c} tz={tz} />
                ))}
              </ul>
            )}
            {canvas!.connections.some((c) => c.kind === "canvas_ics") && <CanvasFeedReport tz={tz} />}
            {!canvas!.connections.some((c) => c.kind === "canvas_ics") && (
              <ol className="space-y-5">
                {!user.isDemo && (
                  <li>
                    <h3 className="mb-2 text-body font-medium text-ink">1. Open your Canvas calendar</h3>
                    <CanvasCalendarLink />
                  </li>
                )}
                <li>
                  <h3 className="mb-1 text-body font-medium text-ink">{user.isDemo ? "1." : "2."} Copy your Calendar Feed link</h3>
                  <p className="text-small text-ink-2">At the bottom right of the calendar, click Calendar Feed and copy the link ending in .ics.</p>
                </li>
                <li>
                  <h3 className="mb-2 text-body font-medium text-ink">{user.isDemo ? "2." : "3."} Paste it here</h3>
                  <CanvasConnect disabledReason={method(canvas, "canvas_ics")?.available ? undefined : method(canvas, "canvas_ics")?.unavailableReason} />
                </li>
              </ol>
            )}
            {!user.isDemo && (
              <Disclosure summary="Canvas API token">
                <CanvasToken host={canvas!.connections.map((c) => c.config.host).find((h): h is string => typeof h === "string")} />
              </Disclosure>
            )}
          </Section>

          <Section id="gradescope" title="Gradescope" state={<StatusLine tone="info">Import only</StatusLine>}>
            <p className="mb-3 text-small text-ink-2">On your Gradescope course page, press ⌘S or Ctrl+S and save as “Webpage, HTML only”.</p>
            <div className="flex flex-wrap gap-2">
              <LinkButton href="/review?import=gradescope" variant="primary">
                Import a saved page
              </LinkButton>
              <LinkButton href="/review?import=gradescope&paste=1">Paste the assignments table</LinkButton>
            </div>
          </Section>

          {(gmail!.status !== "configuration_required" || gmail!.connections.length > 0) && (
          <Section id="gmail" title="Gmail" state={<Overall list={gmail!.connections} />}>
            <p className="mb-4 text-small text-ink-2">Read-only. Only mail from course platforms and your course codes is fetched.</p>
            {gmail!.connections.length > 0 && (
              <ul className="mb-2 border-y border-line">
                {gmail!.connections.map((c) => (
                  <Connection key={c.id} conn={c} tz={tz} onReconnect={connectGmail} />
                ))}
              </ul>
            )}
            {gmail!.connections.length === 0 &&
              (method(gmail, "gmail_oauth")?.available ? (
                <Button variant="primary" onClick={() => connectGmail().catch(() => {})}>
                  Connect Gmail (read-only)
                </Button>
              ) : (
                <p className="text-small text-ink-3">{method(gmail, "gmail_oauth")?.unavailableReason}</p>
              ))}
          </Section>
          )}

          <Section id="class-posts" title="Class announcements" state={<StatusLine tone="info">{gmail!.connections.length ? "From Gmail, or paste" : "Paste to import"}</StatusLine>}>
            <LinkButton href="/review?import=class_post" variant="primary">Paste an announcement</LinkButton>
          </Section>
          <Section id="spreadsheets" title="Schedule spreadsheets" state={sheets.length ? <Overall list={sheets} /> : <StatusLine tone="info">Import or link</StatusLine>}>
            <p className="mb-4 text-small text-ink-2">Share the sheet as “Anyone with the link”. Needs Title and Due date columns.</p>
            {sheets.length > 0 && (
              <ul className="mb-5 border-y border-line">
                {sheets.map((c) => (
                  <Connection key={c.id} conn={c} tz={tz} />
                ))}
              </ul>
            )}
            <WebAdd sheet />
            <div className="mt-4 flex flex-wrap gap-2">
              <LinkButton href="/review?import=spreadsheet">Import a file</LinkButton>
              <LinkButton href="/review?import=spreadsheet&paste=1">Paste cells</LinkButton>
            </div>
          </Section>

          <Section id="syllabus" title="Syllabi" state={<StatusLine tone="info">Import only</StatusLine>}>
            <div className="flex flex-wrap gap-2">
              <LinkButton href="/review?import=syllabus" variant="primary">
                Import a syllabus
              </LinkButton>
            </div>
          </Section>

          <Section id="web" title="Course websites and GitHub" state={sites.length ? <Overall list={sites} /> : <StatusLine tone="off">None added</StatusLine>}>
            {sites.length > 0 && (
              <ul className={cn("mb-5 border-y border-line")}>
                {sites.map((c) => (
                  <Connection key={c.id} conn={c} tz={tz} />
                ))}
              </ul>
            )}
            <WebAdd />
          </Section>
        </>
      )}
    </div>
  );
}
