"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { api, useApi } from "@/lib/api";
import { COURSE_COLORS } from "@/lib/course-colors";
import { timeZoneOptions } from "@/lib/format";
import { useClientValue } from "@/lib/use-client";
import { useBrowserPush } from "@/lib/use-push";
import type { AppUserDTO, CourseDTO, IntegrationCatalogDTO, SettingsDTO, TermListDTO } from "@/lib/types";
import { Button, ErrorText, Field, Input, Logo, Select, Switch, ToastProvider, cn, useToast } from "@/components/ui";
import { WebAdd } from "@/components/sources/WebAdd";
import { ImportPanel } from "@/components/sources/ImportPanel";
import { SchoolPresets, TermForm, TypicalTerms, presetsFor, templatesFor } from "@/components/app/TermDates";
import { SchoolPicker, type SchoolPick } from "@/components/app/SchoolPicker";
import { CanvasCalendarLink } from "@/components/sources/CanvasCalendarLink";

// Courses come last, after every source that adds them.
const STEPS = ["School and term", "Canvas", "Email", "Course materials", "Your courses", "Reminders"] as const;
const zoneName = (z: string) => z.replace(/_/g, " ");

/** `hidden`: steps left out, like Email on a server without Gmail. */
function Shell({ step, hidden, children, onSkipAll, onStep, busy }: { step: number; hidden: number[]; children: ReactNode; onSkipAll: () => void; onStep: (step: number) => void; busy: boolean }) {
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="mx-auto flex max-w-[720px] items-center justify-between px-5 pt-6">
        <Logo />
        {/* On the last step the step's own button finishes setup. */}
        {step < STEPS.length - 1 && (
          <button type="button" disabled={busy} onClick={onSkipAll} className="text-small text-ink-3 hover:text-ink">
            Skip setup
          </button>
        )}
      </header>
      <main className="mx-auto max-w-[720px] px-5 pb-20 pt-10">
        <ol className="mb-8 flex flex-wrap gap-x-4 gap-y-1 text-meta" aria-label="Setup steps">
          {STEPS.map((s, i) => ({ s, i }))
            .filter(({ i }) => !hidden.includes(i))
            .map(({ s, i }, n) => (
              <li key={s} aria-current={i === step ? "step" : undefined} className={cn(i === step ? "font-medium text-ink" : i < step ? "text-accent-text" : "text-ink-3")}>
                <button type="button" disabled={busy || i >= step} onClick={() => onStep(i)} className="enabled:cursor-pointer enabled:hover:underline"><span className="tnum">{n + 1}.</span> {s}</button>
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

function Nav({ onBack, onNext, nextLabel = "Continue", busy, disabled }: { onBack?: () => void; onNext: () => void; nextLabel?: string; busy?: boolean; disabled?: boolean }) {
  return (
    <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-line pt-5">
      {onBack && (
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          Back
        </Button>
      )}
      <div className="flex-1" />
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
  const push = useBrowserPush(s?.capabilities.vapidPublicKey ?? null, s?.user.id);
  const togglePush = async (on: boolean) => {
    setErr(null);
    try {
      if (on) await push.enable();
      else await push.disable();
    } catch (error) {
      setErr(error);
    }
  };
  const canvasConnected = catalog?.find((c) => c.kind === "canvas")?.connections.some((c) => c.kind === "canvas_ics") ?? false;
  const gmail = catalog?.find((c) => c.kind === "gmail");
  const gmailAvailable = !!gmail?.methods.find((m) => m.id === "gmail_oauth")?.available;
  const hidden = gmailAvailable || gmail?.connections.length ? [] : [STEPS.indexOf("Email")];
  if (!courses?.length) hidden.push(STEPS.indexOf("Your courses"));
  const next = () => {
    setErr(null);
    setStep((x) => {
      let n = Math.min(STEPS.length - 1, x + 1);
      while (hidden.includes(n)) n += 1;
      return n;
    });
  };
  const back = () =>
    setStep((x) => {
      let n = Math.max(0, x - 1);
      while (n > 0 && hidden.includes(n)) n -= 1;
      return n;
    });

  if (!s) return null;
  return (
    <Shell step={step} hidden={hidden} onSkipAll={finish} busy={busy} onStep={(i) => { setErr(null); setStep(i); }}>
      {step === 0 && (
        <>
          <StepTitle title="School and term" />
          <div className="max-w-lg space-y-5">
            <SchoolPicker
              school={terms?.school ?? null}
              name={s.school}
              onPick={async (pick: SchoolPick) => {
                await api("/api/settings", { method: "PATCH", json: pick });
                await Promise.all([mutate(), mutateTerms()]);
              }}
            />
            <Field label="Time zone" hint={device && device !== tz ? <>This device: {zoneName(device)}. <button type="button" className="text-accent-text hover:underline" onClick={() => setTz(device)}>Use it</button></> : undefined}>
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
                <h2 id="term-dates" className="text-body font-medium text-ink">Term dates</h2>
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
                <TypicalTerms templates={templatesFor(terms.typical, terms.terms)} timezone={tz} onAdded={termAdded} />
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
          <StepTitle title="Connect Canvas" />
          {canvasConnected ? (
            <p className="text-body text-accent-text">Canvas connected</p>
          ) : (
            <div className="max-w-xl space-y-6">
              <section>
                <h2 className="mb-2 text-body font-medium text-ink">1. Open your Canvas calendar</h2>
                <CanvasCalendarLink />
              </section>
              <section>
                <h2 className="mb-1 text-body font-medium text-ink">2. Copy your Calendar Feed link</h2>
                <p className="text-small text-ink-2">At the bottom right of the calendar, click Calendar Feed and copy the link ending in .ics.</p>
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
                <Field label="Calendar Feed link" hint="Anyone with this link can read your Canvas calendar. Don’t share it.">
                  {(id) => <Input id={id} value={feed} onChange={(e) => setFeed(e.target.value)} placeholder="https://…/feeds/calendars/user_….ics" autoComplete="off" spellCheck={false} />}
                </Field>
                <Button type="submit" variant="primary" loading={busy} disabled={feed.trim().length < 10}>
                  Connect
                </Button>
                <ErrorText error={err} />
              </form>
            </div>
          )}
          <Nav onBack={back} onNext={next} disabled={busy} nextLabel={canvasConnected ? "Continue" : "Continue without Canvas"} />
        </>
      )}

      {step === STEPS.indexOf("Your courses") && (
        <>
          <StepTitle title="Your courses" />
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

      {step === STEPS.indexOf("Email") && (
        <>
          <StepTitle title="Course emails" sub="Read-only. Only mail from course platforms and your course codes is fetched." />
          {gmail?.connections.length ? (
            <p className="text-body text-accent-text">Gmail is connected.</p>
          ) : (
            <Button
              variant="primary"
              onClick={async () => {
                await api("/api/settings", { method: "PATCH", json: { onboarded: true } });
                window.location.assign((await api<{ url: string }>("/api/integrations/gmail/connect", { method: "POST" })).url);
              }}
            >
              Connect Gmail
            </Button>
          )}
          <Nav onBack={back} onNext={next} nextLabel={gmail?.connections.length ? "Continue" : "Continue without Gmail"} />
        </>
      )}

      {step === STEPS.indexOf("Course materials") && (
        <>
          <StepTitle title="Course materials" />
          <h2 className="mb-2 font-medium">Course website or GitHub</h2>
          <fieldset disabled={busy}><WebAdd onBusy={setBusy} onBatch={(id) => setImported((ids) => [...ids, id])} /></fieldset>
          <h2 className="mb-2 mt-6 font-medium">Syllabus file or text</h2>
          <fieldset disabled={busy}><ImportPanel
            onBusy={setBusy}
            defaultKind="syllabus"
            compact
            onImported={(ids) => setImported((l) => [...l, ...ids])}
          /></fieldset>
          {imported.length > 0 && <p className="mt-3 text-small text-accent-text">{imported.length} {imported.length === 1 ? "import" : "imports"} to review</p>}
          <Nav onBack={back} onNext={next} disabled={busy} busy={busy} />
        </>
      )}

      {step === STEPS.indexOf("Reminders") && (
        <>
          <StepTitle title="Reminders" />
          <div className="max-w-md divide-y divide-line border-y border-line">
            {s.capabilities.pushConfigured && push.state !== "unsupported" && (
              <Switch
                checked={push.state === "on"}
                disabled={busy || push.busy || push.state === "denied" || push.state === "unknown" || push.state === "unavailable"}
                onChange={(v) => void togglePush(v)}
                label="Browser notifications"
                description={push.state === "denied" ? "Blocked in browser settings" : push.state === "unavailable" ? "Couldn’t check" : undefined}
              />
            )}
            {s.capabilities.emailConfigured && (
              <Switch
                checked={s.channels.email}
                disabled={busy}
                onChange={(v) => saveReminder({ channels: { ...s.channels, email: v } })}
                label="Email reminders"
                description={s.notificationEmail || s.user.email}
              />
            )}
            <Switch disabled={busy} checked={s.digestEnabled} onChange={(v) => saveReminder({ digestEnabled: v })} label="Daily digest" description={`Every morning at ${s.digestHour}:00`} />
          </div>
          <ErrorText error={err} />
          <Nav busy={busy} onBack={back} onNext={finish} nextLabel={imported.length ? "Review imports" : "Go to Today"} />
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
