"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { api, useApi } from "@/lib/api";
import { COURSE_COLORS } from "@/lib/course-colors";
import { timeZoneOptions } from "@/lib/format";
import { useClientValue } from "@/lib/use-client";
import type { AppUserDTO, CourseDTO, IntegrationCatalogDTO, SettingsDTO, TermListDTO } from "@/lib/types";
import { Button, ErrorText, Field, Input, Logo, Select, Switch, ToastProvider, cn, useToast } from "@/components/ui";
import { WebAdd } from "@/components/sources/WebAdd";
import { ImportPanel } from "@/components/sources/ImportPanel";
import { SchoolPresets, TermForm, TypicalTerms, presetsFor, templatesFor } from "@/components/app/TermDates";
import { SchoolPicker, type SchoolPick } from "@/components/app/SchoolPicker";
import { CanvasCalendarLink } from "@/components/sources/CanvasCalendarLink";

const STEPS = ["School and term", "Canvas", "Your courses", "Email", "Course materials", "Reminders"] as const;
const zoneName = (z: string) => z.replace(/_/g, " ");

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
      <h1 className="tracking-tight text-[30px] font-semibold leading-tight text-ink">{title}</h1>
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
  const { data: terms, mutate: mutateTerms } = useApi<TermListDTO>("/api/terms");
  const { data: catalog, mutate: mutateCatalog } = useApi<IntegrationCatalogDTO[]>("/api/integrations");
  const { data: courses, mutate: mutateCourses } = useApi<CourseDTO[]>("/api/courses");
  const device = useClientValue<string | null>(() => Intl.DateTimeFormat().resolvedOptions().timeZone, null);
  const [tz, setTz] = useState(initial.user.timezone);
  const [termForm, setTermForm] = useState(false);
  const [feed, setFeed] = useState("");
  const [imported, setImported] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const zones = useMemo(() => timeZoneOptions(tz), [tz]);
  const termAdded = async () => {
    setTermForm(false);
    await Promise.all([mutateTerms(), mutate()]);
    toast("Term added");
  };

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
          <StepTitle title="Where do you study?" sub="Everything here is optional and can be changed later in Settings." />
          <div className="max-w-lg space-y-5">
            <SchoolPicker
              school={terms?.school ?? null}
              name={s.school}
              onPick={async (pick: SchoolPick) => {
                await api("/api/settings", { method: "PATCH", json: pick });
                await Promise.all([mutate(), mutateTerms()]);
              }}
            />
            <Field label="Your time zone" hint={device && device !== tz ? <>This device is set to {zoneName(device)}. <button type="button" className="text-accent-text hover:underline" onClick={() => setTz(device)}>Use it</button></> : "Times are shown in this zone. Deadlines from a course in another zone keep that course’s time."}>
              {(id) => (
                <Select id={id} value={tz} onChange={(e) => setTz(e.target.value)} className="max-w-md">
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {zoneName(z)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {terms && (
              <section aria-labelledby="term-dates" className="space-y-3 border-t border-line pt-4">
                <div>
                  <h2 id="term-dates" className="text-body font-medium text-ink">Term dates</h2>
                  <p className="mt-1 text-small text-ink-2">Only needed if your syllabi say things like “Week 5” or “during finals week”. Without term dates those items stay “to be announced” instead of being guessed.</p>
                </div>
                {terms.terms.length > 0 && (
                  <Field label="Current term">
                    {(id) => (
                      <Select id={id} value={s.currentTermId ?? ""} onChange={(e) => patch({ currentTermId: e.target.value || null })} className="max-w-md">
                        <option value="">None</option>
                        {terms.terms.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
                <SchoolPresets presets={presetsFor(terms.schoolPresets, s.school, terms.terms)} onAdded={termAdded} />
                <TypicalTerms templates={templatesFor(terms.typical, terms.terms)} school={terms.school?.name ?? "your school"} timezone={tz} onAdded={termAdded} />
                {termForm ? (
                  <TermForm timezone={tz} onAdded={termAdded} onCancel={() => setTermForm(false)} />
                ) : (
                  <Button size="sm" onClick={() => setTermForm(true)}>
                    Enter term dates
                  </Button>
                )}
              </section>
            )}
          </div>
          <Nav
            busy={busy}
            onNext={async () => {
              setBusy(true);
              try {
                await patch({ timezone: tz });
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
          <StepTitle title="Does your school use Canvas?" sub="If it does, paste your private Calendar Feed link and Due Reminder checks it in the background, with no password or school approval. If not, skip this step and import a syllabus later." />
          {canvasConnected ? (
            <p className="text-body text-accent-text">Canvas is connected and the first sync is done.</p>
          ) : (
            <div className="max-w-xl space-y-6">
              <section>
                <h2 className="mb-2 text-body font-medium text-ink">1. Open your Canvas calendar</h2>
                <CanvasCalendarLink />
              </section>
              <section>
                <h2 className="mb-1 text-body font-medium text-ink">2. Copy your Calendar Feed link</h2>
                <p className="text-small text-ink-2">In Canvas Calendar, click “Calendar Feed” at the bottom right and copy the link. It ends in .ics.</p>
              </section>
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
                <h2 className="mb-2 text-body font-medium text-ink">3. Paste it here</h2>
                <Field label="Calendar Feed link" hint="Stored encrypted; never shown again.">
                  {(id) => <Input id={id} value={feed} onChange={(e) => setFeed(e.target.value)} placeholder="https://…/feeds/calendars/user_….ics" autoComplete="off" spellCheck={false} />}
                </Field>
                <Button type="submit" variant="primary" loading={busy} disabled={feed.trim().length < 10}>
                  Connect
                </Button>
                <ErrorText error={err} />
              </form>
              <p className="text-small text-ink-3">Courses on another platform? There’s no direct connection for it yet. You can add syllabi and course websites in a later step, or add deadlines yourself.</p>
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
          <StepTitle title="Course emails" sub="Deadlines sometimes move by email. If your course email arrives in Gmail, Due Reminder can read it (read-only) and notice extensions and cancellations from course platforms and your course codes — nothing else is read." />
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
            <p className="max-w-xl text-small text-ink-2">Gmail isn’t set up on this server yet (it needs a Google OAuth client).</p>
          )}
          {(gmail?.connections.length ?? 0) === 0 && <p className="mt-3 max-w-xl text-small text-ink-3">Outlook or another email service? Only Gmail can be connected so far. You can save a course email as an .eml file, or paste it, in Review at any time.</p>}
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
              description={s.capabilities.emailConfigured ? `To ${s.notificationEmail || s.user.email} — another address can be set in Settings.` : "Email isn’t set up on this server."}
            />
            <Switch disabled={busy} checked={s.digestEnabled} onChange={(v) => saveReminder({ digestEnabled: v })} label="A daily digest" description={`Every morning at ${s.digestHour}:00 with the next three days. The hour can be changed in Settings.`} />
          </div>
          <p className="mt-3 text-small text-ink-3">Reminders go out 1 week, 3 days, 1 day, 12 hours and 1 hour before each deadline unless you change it. Timing, per-course timing and push notifications for this browser are in Settings.</p>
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
