"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { api, useApi } from "@/lib/api";
import { COURSE_COLORS } from "@/lib/course-colors";
import { useClientValue } from "@/lib/use-client";
import type { AppUserDTO, CourseDTO, IntegrationCatalogDTO, SettingsDTO, TermDTO } from "@/lib/types";
import { Button, ErrorText, Field, Input, Logo, Select, Switch, ToastProvider, cn, useToast } from "@/components/ui";
import { WebAdd } from "@/components/sources/WebAdd";
import { ImportPanel } from "@/components/sources/ImportPanel";

const STEPS = ["School and term", "Canvas", "Your courses", "Email", "Course materials", "Reminders"] as const;

function Shell({ step, children, onSkipAll, onStep, busy }: { step: number; children: ReactNode; onSkipAll: () => void; onStep: (step: number) => void; busy: boolean }) {
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="mx-auto flex max-w-[720px] items-center justify-between px-5 pt-6">
        <Logo />
        <button type="button" disabled={busy} onClick={onSkipAll} className="text-small text-ink-3 hover:text-ink">
          Skip setup
        </button>
      </header>
      <main className="mx-auto max-w-[720px] px-5 pb-20 pt-10">
        <ol className="mb-8 flex flex-wrap gap-x-4 gap-y-1 text-meta" aria-label="Setup steps">
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === step ? "step" : undefined} className={cn(i === step ? "font-medium text-ink" : i < step ? "text-accent-text" : "text-ink-3")}>
              <button type="button" disabled={busy || i >= step} onClick={() => onStep(i)} className="enabled:cursor-pointer enabled:hover:underline"><span className="tnum">{i + 1}.</span> {s}</button>
            </li>
          ))}
        </ol>
        {children}
      </main>
    </div>
  );
}

function StepTitle({ title, sub }: { title: string; sub?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="font-serif text-[26px] font-semibold leading-tight text-ink">{title}</h1>
      {sub && <p className="mt-2 max-w-xl text-body text-ink-2">{sub}</p>}
    </div>
  );
}

function Nav({ onBack, onNext, nextLabel = "Continue", skip, busy, disabled }: { onBack?: () => void; onNext: () => void; nextLabel?: string; skip?: () => void; busy?: boolean; disabled?: boolean }) {
  return (
    <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-line pt-5">
      {onBack && (
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          Back
        </Button>
      )}
      <div className="flex-1" />
      {skip && (
        <Button variant="ghost" onClick={skip}>
          Skip this step
        </Button>
      )}
      <Button variant="primary" onClick={onNext} loading={busy} disabled={disabled}>
        {nextLabel}
      </Button>
    </div>
  );
}

function Flow({ initial }: { initial: SettingsDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const { data: s, mutate } = useApi<SettingsDTO>("/api/settings", { fallbackData: initial });
  const { data: terms, mutate: mutateTerms } = useApi<{ terms: TermDTO[]; presets: Array<TermDTO & { id: string; school: string }> }>("/api/terms");
  const { data: catalog, mutate: mutateCatalog } = useApi<IntegrationCatalogDTO[]>("/api/integrations");
  const { data: courses, mutate: mutateCourses } = useApi<CourseDTO[]>("/api/courses");
  const [school, setSchool] = useState(initial.school ?? "UC San Diego");
  const device = useClientValue<string | null>(() => Intl.DateTimeFormat().resolvedOptions().timeZone, null);
  const [tzChoice, setTz] = useState<string | null>(null);
  // Suggest the device's zone for a brand-new account still on the default.
  const tz = tzChoice ?? (device && initial.user.timezone === "America/Los_Angeles" && device !== initial.user.timezone ? device : initial.user.timezone);
  const [feed, setFeed] = useState("");
  const [imported, setImported] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const zones = useMemo(() => (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [initial.user.timezone], [initial.user.timezone]);

  const finish = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/api/settings", { method: "PATCH", json: { onboarded: true } });
      // Anything imported during setup is reviewed first.
      router.replace(imported.length === 1 ? `/review/${imported[0]}` : imported.length ? "/review" : "/today");
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };
  const patch = (json: Record<string, unknown>) => api("/api/settings", { method: "PATCH", json }).then(() => mutate());
  const saveReminder = async (settings: Record<string, unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await patch(settings);
    } catch (error) {
      setErr(error);
    } finally {
      setBusy(false);
    }
  };
  const canvasConnected = catalog?.find((c) => c.kind === "canvas")?.connections.some((c) => c.kind === "canvas_ics") ?? false;
  const gmail = catalog?.find((c) => c.kind === "gmail");
  const gmailAvailable = !!gmail?.methods.find((m) => m.id === "gmail_oauth")?.available;
  const next = () => {
    setErr(null);
    setStep((x) => Math.min(STEPS.length - 1, x + 1));
  };
  const back = () => setStep((x) => Math.max(0, x - 1));

  if (!s) return null;
  return (
    <Shell step={step} onSkipAll={finish} busy={busy} onStep={(i) => { setErr(null); setStep(i); }}>
      {step === 0 && (
        <>
          <StepTitle title="Where do you study?" sub="This lets “Week 5” and “finals week” in a syllabus turn into real dates, and keeps deadlines in your course’s time zone." />
          <div className="max-w-md space-y-4">
            <Field label="School">{(id) => <Input id={id} value={school} onChange={(e) => setSchool(e.target.value)} />}</Field>
            {terms && (
              <Field label="Current term" hint={terms.terms.length === 0 ? "Pick a term below, or add your school’s dates later in Settings." : undefined}>
                {(id) => (
                  <Select id={id} value={s.currentTermId ?? ""} onChange={(e) => patch({ currentTermId: e.target.value || null })}>
                    <option value="">None yet</option>
                    {terms.terms.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            {terms && terms.presets.filter((p) => !terms.terms.some((t) => t.name === p.name)).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {terms.presets
                  .filter((p) => !terms.terms.some((t) => t.name === p.name))
                  .map((p) => (
                    <Button
                      key={p.id}
                      size="sm"
                      onClick={async () => {
                        await api("/api/terms", { method: "POST", json: { presetId: p.id, makeCurrent: true } });
                        await mutateTerms();
                        await mutate();
                      }}
                    >
                      Use {p.name}
                    </Button>
                  ))}
              </div>
            )}
            <Field label="Your time zone">
              {(id) => (
                <Select id={id} value={tz} onChange={(e) => setTz(e.target.value)}>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, " ")}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Nav
            busy={busy}
            onNext={async () => {
              setBusy(true);
              try {
                await patch({ school: school.trim() || null, timezone: tz });
                next();
              } catch (e) {
                setErr(e);
              } finally {
                setBusy(false);
              }
            }}
          />
          <ErrorText error={err} />
        </>
      )}

      {step === 1 && (
        <>
          <StepTitle title="Connect Canvas" sub="Canvas gives you a private calendar link with every assignment, quiz and exam. Due Reminder checks it in the background — no password, no school approval." />
          {canvasConnected ? (
            <p className="text-body text-accent-text">Canvas is connected and the first sync is done.</p>
          ) : (
            <div className="grid gap-6 md:grid-cols-2">
              <ol className="space-y-2 text-small text-ink-2">
                <li>
                  1. Open{" "}
                  <a href="https://canvas.ucsd.edu/calendar" target="_blank" rel="noreferrer noopener" className="text-accent-text hover:underline">
                    canvas.ucsd.edu/calendar
                  </a>{" "}
                  in another tab (sign in there as usual).
                </li>
                <li>2. Bottom right: click “Calendar Feed”.</li>
                <li>3. Copy the link (it ends in .ics) and paste it here.</li>
                <li className="text-ink-3">Not at UCSD? Same steps on your school’s Canvas.</li>
              </ol>
              <form
                className="space-y-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  setErr(null);
                  try {
                    await api("/api/integrations/canvas-ics", { method: "POST", json: { url: feed } });
                    setFeed("");
                    await Promise.all([mutateCatalog(), mutateCourses()]);
                    toast("Canvas connected");
                  } catch (e2) {
                    setErr(e2);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Field label="Calendar Feed link" hint="Stored encrypted; never shown again.">
                  {(id) => <Input id={id} value={feed} onChange={(e) => setFeed(e.target.value)} placeholder="https://canvas.ucsd.edu/feeds/calendars/user_….ics" autoComplete="off" spellCheck={false} />}
                </Field>
                <Button type="submit" variant="primary" loading={busy} disabled={feed.trim().length < 10}>
                  Connect
                </Button>
                <ErrorText error={err} />
              </form>
            </div>
          )}
          <Nav onBack={back} onNext={next} skip={canvasConnected ? undefined : next} nextLabel={canvasConnected ? "Continue" : "Continue without Canvas"} />
        </>
      )}

      {step === 2 && (
        <>
          <StepTitle title="Your courses" sub={courses?.length ? "These came from your sources. Give them a readable name and colour, and archive any you’ve already finished." : "No courses yet. They appear automatically when Canvas or a syllabus mentions them."} />
          <ul className="border-y border-line">
            {(courses ?? []).map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 border-b border-line py-2.5 last:border-0">
                <div className="flex gap-1">
                  {COURSE_COLORS.slice(0, 6).map((col) => (
                    <button
                      key={col}
                      type="button"
                      aria-label={`Colour ${col}`}
                      aria-pressed={c.color.toLowerCase() === col.toLowerCase()}
                      onClick={() => api(`/api/courses/${c.id}`, { method: "PATCH", json: { color: col } }).then(() => mutateCourses())}
                      className={cn("h-5 w-5 rounded-full ring-offset-2 ring-offset-canvas", c.color.toLowerCase() === col.toLowerCase() && "ring-2 ring-ink")}
                      style={{ background: col }}
                    />
                  ))}
                </div>
                <span className="w-24 text-body font-medium text-ink">{c.code}</span>
                <Input
                  aria-label={`Name for ${c.code}`}
                  defaultValue={c.name ?? ""}
                  placeholder="Course name (optional)"
                  className="min-w-0 flex-1"
                  onBlur={(e) => e.target.value !== (c.name ?? "") && api(`/api/courses/${c.id}`, { method: "PATCH", json: { name: e.target.value.trim() || null } }).then(() => mutateCourses())}
                />
                <label className="flex items-center gap-1.5 text-small text-ink-2">
                  <input type="checkbox" className="accent-[var(--accent)]" checked={c.archived} onChange={(e) => api(`/api/courses/${c.id}`, { method: "PATCH", json: { hidden: e.target.checked } }).then(() => mutateCourses())} />
                  Finished
                </label>
              </li>
            ))}
          </ul>
          <Nav onBack={back} onNext={next} />
        </>
      )}

      {step === 3 && (
        <>
          <StepTitle title="Course emails" sub="Instructors often move deadlines by email. With Gmail connected (read-only), Due Reminder notices extensions and cancellations from course platforms and your course codes — nothing else is read." />
          {gmail?.connections.length ? (
            <p className="text-body text-accent-text">Gmail is connected.</p>
          ) : gmailAvailable ? (
            <Button
              variant="primary"
              onClick={async () => {
                await api("/api/settings", { method: "PATCH", json: { onboarded: true } });
                window.location.assign((await api<{ url: string }>("/api/integrations/gmail/connect", { method: "POST" })).url);
              }}
            >
              Connect Gmail (read-only)
            </Button>
          ) : (
            <p className="max-w-xl text-small text-ink-2">Gmail isn’t set up on this server yet (it needs a Google OAuth client). You can still import emails as .eml files or paste them in Review at any time.</p>
          )}
          <Nav onBack={back} onNext={next} skip={next} />
        </>
      )}

      {step === 4 && (
        <>
          <StepTitle title="Course materials" sub="Add a public course website, a GitHub repository, or a syllabus. Review the deadlines after setup." />
          <h2 className="mb-2 font-medium">Course website or GitHub</h2>
          <fieldset disabled={busy}><WebAdd onBusy={setBusy} onBatch={(id) => setImported((ids) => [...ids, id])} /></fieldset>
          <h2 className="mb-2 mt-6 font-medium">Syllabus file or text</h2>
          <fieldset disabled={busy}><ImportPanel
            onBusy={setBusy}
            defaultKind="syllabus"
            compact
            onImported={(ids) => {
              setImported((l) => [...l, ...ids]);
              toast(`Read ${ids.length} file${ids.length > 1 ? "s" : ""} — you’ll review what was found at the end of setup`);
            }}
          /></fieldset>
          {imported.length > 0 && <p className="mt-3 text-small text-accent-text">{imported.length} import{imported.length > 1 ? "s" : ""} waiting for review.</p>}
          <Nav onBack={back} onNext={next} disabled={busy} busy={busy} />
        </>
      )}

      {step === 5 && (
        <>
          <StepTitle title="Reminders" sub="Reminders are sent by the server, so they reach you with the app closed. In-app reminders are always on." />
          <div className="max-w-md divide-y divide-line border-y border-line">
            <Switch
              checked={s.channels.email}
              disabled={busy || !s.capabilities.emailConfigured}
              onChange={(v) => saveReminder({ channels: { ...s.channels, email: v } })}
              label="Email reminders"
              description={s.capabilities.emailConfigured ? `To ${s.user.email}` : "Email isn’t set up on this server."}
            />
            <Switch disabled={busy} checked={s.digestEnabled} onChange={(v) => saveReminder({ digestEnabled: v })} label="A daily digest" description={`Every morning at ${s.digestHour}:00 with the next three days.`} />
          </div>
          <p className="mt-3 text-small text-ink-3">Default timing: 1 week, 3 days, 1 day, 12 hours and 1 hour before. Push notifications for this browser, and per-course timing, are in Settings.</p>
          <ErrorText error={err} />
          <Nav busy={busy} onBack={back} onNext={finish} nextLabel={imported.length ? "Review what was imported" : "Go to Today"} />
        </>
      )}
    </Shell>
  );
}

export function WelcomeFlow({ initial }: { initial: SettingsDTO; user: AppUserDTO }) {
  return (
    <SWRConfig value={{ revalidateOnFocus: true }}>
      <ToastProvider>
        <Flow initial={initial} />
      </ToastProvider>
    </SWRConfig>
  );
}
