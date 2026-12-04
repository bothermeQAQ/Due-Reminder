"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { DateTime } from "luxon";
import { useEffect, useMemo, useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { eventIso } from "@/lib/tasks";
import { useNow } from "@/lib/use-now";
import type { IntegrationCatalogDTO, IntegrationDTO, TaskDTO } from "@/lib/types";
import { Button, ErrorText, Field, Input, LinkButton, Note, PageTitle, Skeleton, StatusLine, cn, useToast } from "@/components/ui";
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
    <Disclosure summary="Check what Canvas sent (compare with your Canvas calendar)">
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
      <p className="mt-3 text-meta text-ink-3">
        Canvas feeds cover 30 days back to one year ahead. Assignments due at 11:59 PM arrive without a time; Due Reminder shows them at 11:59 PM in your term’s time zone. If something in Canvas is missing here, it may be an ungraded event, a different section, or an assignment with no due date (those aren’t in the feed).{" "}
        <Link href="/tasks?status=all" className="text-accent-text hover:underline">
          See every item
        </Link>
      </p>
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
          toast("Canvas connected — first sync done");
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Calendar Feed link" hint="Private to you. It’s stored encrypted and never shown again; anyone with the link can read your Canvas calendar, so don’t share it.">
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
      <p className="text-small text-ink-2">
        The API adds submission status, “available until” dates and announcements. Use it only if your school allows students to create access tokens (Canvas → Account → Settings → “+ New Access Token”). If the button isn’t there, your school has turned it off — the Calendar Feed is enough.
      </p>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="Canvas address">{(id) => <Input id={id} value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://canvas.yourschool.edu" spellCheck={false} />}</Field>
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
    if (connected) toast(`${connected === "gmail" ? "Gmail" : "Canvas"} connected. The first sync is running.`);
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
  const gradescope = get("gradescope");
  const syllabus = get("syllabus");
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
            <p className="mb-4 text-small text-ink-2">Sync assignments, quizzes and exams with your private Canvas calendar feed. Your password and two-factor authentication stay with your school.</p>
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
                  <p className="text-small text-ink-2">In Canvas Calendar, click “Calendar Feed” at the bottom right and copy the link. It ends in .ics.</p>
                </li>
                <li>
                  <h3 className="mb-2 text-body font-medium text-ink">{user.isDemo ? "2." : "3."} Paste it here</h3>
                  <CanvasConnect disabledReason={method(canvas, "canvas_ics")?.available ? undefined : method(canvas, "canvas_ics")?.unavailableReason} />
                </li>
              </ol>
            )}
            {!user.isDemo && (
              <Disclosure summary="Advanced: Canvas API token (optional)">
                <CanvasToken host={canvas!.connections.map((c) => c.config.host).find((h): h is string => typeof h === "string")} />
              </Disclosure>
            )}
            {method(canvas, "canvas_oauth") && !method(canvas, "canvas_oauth")!.available && <p className="mt-3 text-meta text-ink-3">“Sign in with Canvas” needs a developer key from your school’s Canvas admins; none is configured, so it isn’t offered.</p>}
          </Section>

          <Section id="gradescope" title="Gradescope" state={<StatusLine tone="info">Import only</StatusLine>}>
            <p className="mb-3 text-small text-ink-2">Gradescope has no API for students. Import a saved course page or use Canvas and Gmail. Your Gradescope password stays with Gradescope.</p>
            <Disclosure summary="Import options">
              <ul className="mb-4 space-y-2 text-small">
              <li>
                <span className="font-medium text-ink">Through Canvas — automatic.</span> <span className="text-ink-2">Gradescope assignments your instructor linked in Canvas already arrive with the Canvas feed.</span>
              </li>
              <li>
                <span className="font-medium text-ink">Through Gmail — automatic.</span> <span className="text-ink-2">Gradescope’s “submission received” emails mark the task as submitted{gmail?.connections.length ? "" : " once Gmail is connected"}.</span>
              </li>
              <li>
                <span className="font-medium text-ink">Save your course page — one minute.</span> <span className="text-ink-2">Open the course on gradescope.com, press ⌘S (Mac) or Ctrl+S, choose “Webpage, HTML only”, then import the file. You get release, due and late-due dates and your submission status.</span>
              </li>
              </ul>
            </Disclosure>
            <div className="mt-3 flex flex-wrap gap-2">
              <LinkButton href="/review?import=gradescope" variant="primary">
                Import a saved page
              </LinkButton>
              <LinkButton href="/review?import=gradescope&paste=1">Paste the assignments table</LinkButton>
            </div>
            <p className="mt-3 text-meta text-ink-3">{gradescope?.statusDetail.replace(/^Direct API unsupported · import your saved course page instead · /, "So far: ")}</p>
          </Section>

          <Section
            id="gmail"
            title="Gmail"
            state={gmail!.status === "configuration_required" ? <StatusLine tone="off">Not set up on this server</StatusLine> : <Overall list={gmail!.connections} />}
          >
            <p className="mb-4 text-small text-ink-2">Catches extensions, cancellations and room changes announced by email. Read-only; only messages from course platforms (Canvas, Gradescope, Ed Discussion, Piazza) and your course codes are fetched, and email text never leaves this server.</p>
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
              ) : gmail!.status === "configuration_required" ? (
                <Note>
                  Connecting Gmail needs a Google Cloud OAuth client on this server (a one-time setup by whoever runs Due Reminder — see <span className="font-medium">docs/REAL_ACCOUNT_SETUP.md</span>). Until then you can{" "}
                  <Link href="/review?import=email" className="font-medium text-accent-text hover:underline">
                    import emails as .eml files
                  </Link>{" "}
                  or paste them.
                </Note>
              ) : (
                <p className="text-small text-ink-3">{method(gmail, "gmail_oauth")?.unavailableReason}</p>
              ))}
            {(gmail!.connections.length > 0 || method(gmail, "gmail_oauth")?.available) && <Disclosure summary="When Gmail needs reconnection"><p className="text-small text-ink-2">For Google apps in testing, access expires after seven days. Reconnect here to resume syncing.</p></Disclosure>}
          </Section>

          <Section id="class-posts" title="Class announcements" state={<StatusLine tone="info">{gmail!.connections.length ? "From Gmail, or paste" : "Paste to import"}</StatusLine>}>
            <p className="mb-3 text-small text-ink-2">
              With Gmail connected, notification emails from Ed Discussion and Piazza are checked with your other course mail. Forum emails include student posts, so what they find always waits in Review. You can also paste a post from Ed, Piazza or Teams with the day it was posted.
            </p>
            <LinkButton href="/review?import=class_post" variant="primary">Paste an announcement</LinkButton>
          </Section>
          <Section id="spreadsheets" title="Schedule spreadsheets" state={sheets.length ? <Overall list={sheets} /> : <StatusLine tone="info">Import or link</StatusLine>}>
            <p className="mb-4 text-small text-ink-2">
              Link a Google Sheet shared as “Anyone with the link” and it is checked for edits like a course website. The first read goes to Review. You can also upload a CSV or TSV, or paste copied cells. Include the title and due date columns.
            </p>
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
            <p className="mb-4 text-small text-ink-2">
              Upload a PDF or paste the schedule. Review each deadline beside the original sentence before adding it. Unannounced dates stay open.
            </p>
            <div className="flex flex-wrap gap-2">
              <LinkButton href="/review?import=syllabus" variant="primary">
                Import a syllabus
              </LinkButton>
            </div>
            <p className="mt-3 text-meta text-ink-3">{syllabus?.statusDetail.replace("Import-only source · ", "")}</p>
          </Section>

          <Section id="web" title="Course websites and GitHub" state={sites.length ? <Overall list={sites} /> : <StatusLine tone="off">None added</StatusLine>}>
            <p className="mb-4 text-small text-ink-2">Public course pages and repositories are checked for changes. The first read goes to Review; after that, changes sync automatically and moved dates are flagged.</p>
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
