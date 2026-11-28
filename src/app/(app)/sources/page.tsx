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
import { useAppData } from "@/components/app/AppData";
import { Connection } from "@/components/sources/Connection";

function Section({ id, title, state, children }: { id: string; title: string; state: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-b border-line py-8 first:pt-0 last:border-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-serif text-[20px] font-semibold text-ink">{title}</h2>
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
            <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://canvas.ucsd.edu/feeds/calendars/user_….ics" autoComplete="off" spellCheck={false} disabled={!!disabledReason} />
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

function CanvasToken() {
  const toast = useToast();
  const [base, setBase] = useState("https://canvas.ucsd.edu");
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
        <Field label="Canvas address">{(id) => <Input id={id} value={base} onChange={(e) => setBase(e.target.value)} />}</Field>
        <Field label="Access token">{(id) => <Input id={id} type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />}</Field>
        <Button type="submit" loading={busy} disabled={token.length < 10}>
          Connect
        </Button>
      </div>
      <ErrorText error={err} />
    </form>
  );
}

function WebAdd() {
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
        setErr(null);
        try {
          const r = await api<{ batchId: string | null }>("/api/integrations/web", { method: "POST", json: { url, courseCode: code || null } });
          setUrl("");
          await refreshAll();
          toast(r.batchId ? "Page read — review what was found" : "Added. No deadlines found on it yet.");
          if (r.batchId) window.location.assign(`/review/${r.batchId}`);
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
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
  const gradescope = get("gradescope");
  const syllabus = get("syllabus");
  const method = (c: IntegrationCatalogDTO | undefined, id: string) => c?.methods.find((m) => m.id === id);
  const connectGmail = async () => {
    window.location.assign((await api<{ url: string }>("/api/integrations/gmail/connect", { method: "POST" })).url);
  };

  return (
    <div className="mx-auto max-w-[760px]">
      <Flash />
      <PageTitle title="Sources" sub="Where your deadlines come from. Each source says in plain words whether it’s working." />
      {error && <p className="text-danger">{(error as Error).message}</p>}
      {!catalog && !error && <Skeleton rows={6} />}
      {catalog && (
        <>
          <Section id="canvas" title="Canvas" state={<Overall list={canvas!.connections} />}>
            <p className="mb-4 text-small text-ink-2">Assignments, quizzes and exam events from every course, kept in sync automatically. Uses Canvas’s own Calendar Feed — no school approval and no password needed.</p>
            {canvas!.connections.length > 0 && (
              <ul className="mb-2 border-y border-line">
                {canvas!.connections.map((c) => (
                  <Connection key={c.id} conn={c} tz={tz} />
                ))}
              </ul>
            )}
            {canvas!.connections.some((c) => c.kind === "canvas_ics") && <CanvasFeedReport tz={tz} />}
            {!canvas!.connections.some((c) => c.kind === "canvas_ics") && (
              <div className="grid gap-6 md:grid-cols-2">
                <div>
                  <h3 className="mb-2 text-small font-semibold text-ink">Find your feed link (UC San Diego)</h3>
                  <Steps
                    steps={[
                      <>
                        Open{" "}
                        <a href="https://canvas.ucsd.edu/calendar" target="_blank" rel="noreferrer noopener" className="text-accent-text hover:underline">
                          canvas.ucsd.edu/calendar
                        </a>{" "}
                        and sign in as usual (SSO/Duo happen on UCSD’s site, not here).
                      </>,
                      <>Make sure all your courses are ticked in the calendar list on the right.</>,
                      <>At the bottom right, click “Calendar Feed”.</>,
                      <>Copy the link that appears (it ends in .ics) and paste it here.</>,
                    ]}
                  />
                  <p className="mt-2 text-meta text-ink-3">Other schools: the same steps on your school’s Canvas address.</p>
                </div>
                <CanvasConnect disabledReason={method(canvas, "canvas_ics")?.available ? undefined : method(canvas, "canvas_ics")?.unavailableReason} />
              </div>
            )}
            {!user.isDemo && (
              <Disclosure summary="Advanced: Canvas API token (optional)">
                <CanvasToken />
              </Disclosure>
            )}
            {method(canvas, "canvas_oauth") && !method(canvas, "canvas_oauth")!.available && <p className="mt-3 text-meta text-ink-3">“Sign in with Canvas” needs a developer key from your school’s Canvas admins; none is configured, so it isn’t offered.</p>}
          </Section>

          <Section id="gradescope" title="Gradescope" state={<StatusLine tone="info">Import only</StatusLine>}>
            <p className="mb-3 text-small text-ink-2">Gradescope has no API for students, and Due Reminder won’t log in with your password. These routes are allowed and work today:</p>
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
            <div className="flex flex-wrap gap-2">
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
            <p className="mb-4 text-small text-ink-2">Catches extensions, cancellations and room changes announced by email. Read-only; only messages from course platforms and your course codes are fetched, and email text never leaves this server.</p>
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
            <p className="mt-3 text-meta text-ink-3">While the Google app is in “Testing” mode, Google ends the authorization after 7 days; Due Reminder will then say “Needs you to sign in again”.</p>
          </Section>

          <Section id="syllabus" title="Syllabi" state={<StatusLine tone="info">Import only</StatusLine>}>
            <p className="mb-4 text-small text-ink-2">
              Upload a syllabus PDF (scanned ones too) or paste the schedule. Every item found is shown with the sentence it came from, and nothing is added until you confirm. “Week 5” uses your term calendar; dates the syllabus doesn’t give stay “to be announced” instead of being guessed.
            </p>
            <div className="flex flex-wrap gap-2">
              <LinkButton href="/review?import=syllabus" variant="primary">
                Import a syllabus
              </LinkButton>
            </div>
            <p className="mt-3 text-meta text-ink-3">{syllabus?.statusDetail.replace("Import-only source · ", "")}</p>
          </Section>

          <Section id="web" title="Course websites and GitHub" state={web!.connections.length ? <Overall list={web!.connections} /> : <StatusLine tone="off">None added</StatusLine>}>
            <p className="mb-4 text-small text-ink-2">Public course pages and repositories are checked for changes. The first read goes to Review; after that, changes sync automatically and moved dates are flagged.</p>
            {web!.connections.length > 0 && (
              <ul className={cn("mb-5 border-y border-line")}>
                {web!.connections.map((c) => (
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
