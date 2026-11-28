"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import { useClientValue } from "@/lib/use-client";
import type { SettingsDTO, TermDTO } from "@/lib/types";
import { Button, CourseDot, Dialog, ErrorText, Field, Group, Input, Note, PageTitle, Segmented, Select, Skeleton, Switch, cn, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";

const OFFSETS = [
  { m: 20160, label: "2 weeks" },
  { m: 10080, label: "1 week" },
  { m: 4320, label: "3 days" },
  { m: 2880, label: "2 days" },
  { m: 1440, label: "1 day" },
  { m: 720, label: "12 hours" },
  { m: 360, label: "6 hours" },
  { m: 180, label: "3 hours" },
  { m: 60, label: "1 hour" },
  { m: 30, label: "30 min" },
];

function b64ToBytes(base64: string) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

const SECTIONS = [
  ["account", "Account"],
  ["appearance", "Appearance"],
  ["term", "School and term"],
  ["notifications", "Notifications"],
  ["calendar", "Calendar export"],
  ["sync", "Sync"],
  ["courses", "Courses"],
  ["privacy", "Privacy and data"],
] as const;

function useSave(mutate: () => unknown) {
  const toast = useToast();
  return async (patch: Partial<Record<string, unknown>>, msg = "Saved") => {
    try {
      await api("/api/settings", { method: "PATCH", json: patch });
      await mutate();
      refreshAll();
      if (msg) toast(msg);
    } catch (e) {
      toast.error(e);
    }
  };
}

function Account({ s, save }: { s: SettingsDTO; save: ReturnType<typeof useSave> }) {
  const toast = useToast();
  const [name, setName] = useState(s.user.name ?? "");
  const [pw, setPw] = useState({ current: "", next: "" });
  const [pwErr, setPwErr] = useState<unknown>(null);
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [s.user.timezone];
  const deviceTz = useClientValue<string | null>(() => Intl.DateTimeFormat().resolvedOptions().timeZone, null);
  return (
    <Group id="account" title="Account" description={s.user.isDemo ? "Demo accounts can’t change the password or email." : s.user.email}>
      <div className="space-y-4">
        <Field label="Name">
          {(id) => (
            <div className="flex gap-2">
              <Input id={id} value={name} onChange={(e) => setName(e.target.value)} className="max-w-xs" />
              {name !== (s.user.name ?? "") && <Button onClick={() => save({ name: name.trim() || null })}>Save</Button>}
            </div>
          )}
        </Field>
        <Field label="Your time zone" hint={deviceTz && deviceTz !== s.user.timezone ? `This device is set to ${deviceTz.replace(/_/g, " ")}. Deadlines stay tied to your course’s time zone either way.` : "Times are shown in this zone. Canvas deadlines keep their course time zone."}>
          {(id) => (
            <div className="flex flex-wrap gap-2">
              <Select id={id} value={s.user.timezone} onChange={(e) => save({ timezone: e.target.value }, "Time zone changed")} className="max-w-xs">
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, " ")}
                  </option>
                ))}
              </Select>
              {deviceTz && deviceTz !== s.user.timezone && <Button onClick={() => save({ timezone: deviceTz }, "Time zone changed")}>Use {deviceTz.split("/").pop()?.replace(/_/g, " ")}</Button>}
            </div>
          )}
        </Field>
        {!s.user.isDemo && (
          <form
            className="space-y-2 border-t border-line pt-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setPwErr(null);
              try {
                await api("/api/auth/password", { method: "POST", json: pw });
                setPw({ current: "", next: "" });
                toast("Password changed. Other devices were signed out.");
                window.location.assign("/login");
              } catch (e2) {
                setPwErr(e2);
              }
            }}
          >
            <p className="text-small font-medium text-ink-2">Change password</p>
            <div className="grid max-w-md gap-2 sm:grid-cols-2">
              <Input type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
              <Input type="password" autoComplete="new-password" placeholder="New password (10+ characters)" aria-label="New password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
            </div>
            <ErrorText error={pwErr} />
            <Button type="submit" disabled={!pw.current || pw.next.length < 10}>
              Change password
            </Button>
          </form>
        )}
      </div>
    </Group>
  );
}

function Appearance() {
  const { pref, setPref } = useTheme();
  return (
    <Group id="appearance" title="Appearance" description="Saved on this device.">
      <Segmented
        label="Theme"
        value={pref}
        onChange={setPref}
        options={[
          { value: "system", label: "Match system" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
      />
    </Group>
  );
}

function Term({ s, save }: { s: SettingsDTO; save: ReturnType<typeof useSave> }) {
  const toast = useToast();
  const { data, mutate } = useApi<{ terms: TermDTO[]; presets: Array<TermDTO & { id: string; school: string }> }>("/api/terms");
  const [school, setSchool] = useState(s.school ?? "");
  const [custom, setCustom] = useState(false);
  const [form, setForm] = useState({ name: "", startDate: "", endDate: "", week1Start: "", finalsStart: "", finalsEnd: "" });
  const [err, setErr] = useState<unknown>(null);
  const add = async (body: Record<string, unknown>) => {
    try {
      await api("/api/terms", { method: "POST", json: { ...body, makeCurrent: true } });
      await mutate();
      refreshAll();
      toast("Term added and selected");
      setCustom(false);
    } catch (e) {
      setErr(e);
    }
  };
  const current = data?.terms.find((t) => t.id === s.currentTermId);
  const unused = data?.presets.filter((p) => !data.terms.some((t) => t.name === p.name)) ?? [];
  return (
    <Group id="term" title="School and term" description="“Week 5”, “finals week” and the Upcoming view use the current term’s calendar.">
      <div className="space-y-4">
        <Field label="School">
          {(id) => (
            <div className="flex gap-2">
              <Input id={id} value={school} onChange={(e) => setSchool(e.target.value)} placeholder="UC San Diego" className="max-w-xs" />
              {school !== (s.school ?? "") && <Button onClick={() => save({ school: school.trim() || null })}>Save</Button>}
            </div>
          )}
        </Field>
        {data && (
          <Field label="Current term" hint={current ? `${current.startDate} – ${current.endDate}${current.week1Start ? ` · week 1 starts ${current.week1Start}` : ""}${current.finalsStart ? ` · finals ${current.finalsStart} – ${current.finalsEnd}` : ""}` : undefined}>
            {(id) => (
              <Select id={id} value={s.currentTermId ?? ""} onChange={(e) => save({ currentTermId: e.target.value || null }, "Current term changed")} className="max-w-xs">
                <option value="">None</option>
                {data.terms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="flex flex-wrap gap-2">
          {unused.map((p) => (
            <Button key={p.id} size="sm" onClick={() => add({ presetId: p.id })}>
              Add {p.name}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setCustom((c) => !c)}>
            Another school’s term…
          </Button>
        </div>
        {unused.length > 0 && <p className="text-meta text-ink-3">Switching to a new term keeps your old courses; archive them from each course’s settings when they end.</p>}
        {custom && (
          <form
            className="grid max-w-lg gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              add({ ...form, week1Start: form.week1Start || null, finalsStart: form.finalsStart || null, finalsEnd: form.finalsEnd || null, timezone: s.user.timezone });
            }}
          >
            <Field label="Name" className="sm:col-span-2">
              {(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Spring 2027" />}
            </Field>
            {(
              [
                ["startDate", "First day"],
                ["endDate", "Last day"],
                ["week1Start", "Monday of week 1"],
                ["finalsStart", "Finals start"],
                ["finalsEnd", "Finals end"],
              ] as const
            ).map(([k, l]) => (
              <Field key={k} label={l}>
                {(id) => <Input id={id} type="date" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
              </Field>
            ))}
            <ErrorText error={err} className="sm:col-span-2" />
            <div className="sm:col-span-2">
              <Button type="submit" variant="primary" disabled={!form.name || !form.startDate || !form.endDate}>
                Add term
              </Button>
            </div>
          </form>
        )}
      </div>
    </Group>
  );
}

function Notifications({ s, save }: { s: SettingsDTO; save: ReturnType<typeof useSave> }) {
  const toast = useToast();
  const [email, setEmail] = useState(s.notificationEmail ?? "");
  const [push, setPush] = useState<"unknown" | "unsupported" | "denied" | "off" | "on">("unknown");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setPush("unsupported");
      if (Notification.permission === "denied") return setPush("denied");
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      setPush(sub ? "on" : "off");
    })().catch(() => setPush("off"));
  }, []);
  const enablePush = async () => {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setPush(perm === "denied" ? "denied" : "off");
        throw new Error("Notifications weren’t allowed for this site.");
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(s.capabilities.vapidPublicKey!) });
      await api("/api/push", { method: "POST", json: sub.toJSON() });
      await save({ channels: { ...s.channels, push: true } }, "Push is on for this browser");
      setPush("on");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const disablePush = async () => {
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await api("/api/push", { method: "DELETE", json: { endpoint: sub.endpoint } });
      await sub.unsubscribe();
    }
    setPush("off");
    toast("Push is off for this browser");
  };
  const test = async (channel: "in_app" | "email" | "push") => {
    try {
      const r = await api<{ status?: string; error?: string }>("/api/notifications/test", { method: "POST", json: { channel } });
      toast(r.error ? `Not sent: ${r.error}` : channel === "in_app" ? "Test added to Notifications" : `Test ${channel === "email" ? "email" : "push"} sent`);
      refreshAll();
    } catch (e) {
      toast.error(e);
    }
  };
  const offsets = s.reminderOffsets;
  return (
    <Group id="notifications" title="Notifications" description="Reminders are sent by the server, so they arrive with the app closed — as long as the server is running (see Sync).">
      <div className="space-y-6">
        <div>
          <p className="mb-2 text-small font-medium text-ink-2">Remind me before each deadline</p>
          <div className="flex flex-wrap gap-1.5">
            {OFFSETS.map((o) => {
              const on = offsets.includes(o.m);
              return (
                <button
                  key={o.m}
                  type="button"
                  aria-pressed={on}
                  onClick={() => save({ reminderOffsets: on ? offsets.filter((x) => x !== o.m) : [...offsets, o.m] }, "")}
                  className={cn("h-7 rounded-control border px-2.5 text-small pointer-coarse:h-9", on ? "border-accent bg-accent-soft text-accent-text" : "border-line-strong text-ink-2 hover:bg-subtle")}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-meta text-ink-3">Only the most recent reminder is sent after downtime — never a burst of stale ones. Courses and single tasks can override this.</p>
        </div>

        <div className="divide-y divide-line border-y border-line">
          <Switch checked disabled onChange={() => {}} label="In the app" description="Always on: the Notifications page and the count in the sidebar." />
          <div className="py-2.5">
            <Switch
              checked={s.channels.email}
              disabled={!s.capabilities.emailConfigured || s.user.isDemo}
              onChange={(v) => save({ channels: { ...s.channels, email: v } }, v ? "Email reminders on" : "Email reminders off")}
              label="Email"
              description={!s.capabilities.emailConfigured ? "This server has no email (SMTP) set up, so email can’t be sent." : s.user.isDemo ? "Not available in the demo." : `Sent to ${s.notificationEmail || s.user.email}.`}
            />
            {s.channels.email && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Input type="email" aria-label="Send reminders to" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={s.user.email} className="max-w-xs" />
                {email !== (s.notificationEmail ?? "") && <Button onClick={() => save({ notificationEmail: email || null })}>Save</Button>}
                <Button variant="ghost" onClick={() => test("email")}>
                  Send a test
                </Button>
              </div>
            )}
          </div>
          <div className="py-2.5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-body text-ink">Push on this browser</p>
                <p className="mt-0.5 text-small text-ink-3">
                  {!s.capabilities.pushConfigured
                    ? "This server has no push keys (VAPID) set up."
                    : push === "unsupported"
                      ? "This browser doesn’t support Web Push. On iPhone, add Due Reminder to the Home Screen first (Share → Add to Home Screen), then open it from there."
                      : push === "denied"
                        ? "Notifications are blocked for this site in the browser settings."
                        : push === "on"
                          ? `On. ${s.pushSubscriptions} browser${s.pushSubscriptions === 1 ? "" : "s"} subscribed in total.`
                          : "Get reminders as system notifications, even with the tab closed."}
                </p>
              </div>
              {s.capabilities.pushConfigured && push !== "unsupported" && push !== "denied" && (push === "on" ? <Button onClick={disablePush}>Turn off</Button> : <Button variant="primary" loading={busy} onClick={enablePush}>Turn on</Button>)}
            </div>
            {push === "on" && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => test("push")}>
                Send a test push
              </Button>
            )}
          </div>
        </div>

        <div className="divide-y divide-line border-y border-line">
          <div className="py-2.5">
            <Switch checked={s.digestEnabled} onChange={(v) => save({ digestEnabled: v })} label="Daily digest" description="One message a day with the next three days and anything overdue." />
            {s.digestEnabled && (
              <Select aria-label="Digest time" className="mt-1 w-auto" value={s.digestHour} onChange={(e) => save({ digestHour: Number(e.target.value) })}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    at {h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`}
                  </option>
                ))}
              </Select>
            )}
          </div>
          <Switch checked={s.overdueAlerts} onChange={(v) => save({ overdueAlerts: v })} label="Overdue alerts" description="Once per deadline, within a week after it passes." />
          <Switch checked={s.changeAlerts} onChange={(v) => save({ changeAlerts: v })} label="Deadline changes" description="When a source moves or cancels a deadline, or two sources disagree." />
          <Switch checked={s.newTaskAlerts} onChange={(v) => save({ newTaskAlerts: v })} label="New tasks" description="When a sync finds new assignments." />
        </div>
        <Button variant="ghost" size="sm" onClick={() => test("in_app")}>
          Add a test notification
        </Button>
      </div>
    </Group>
  );
}

function CalendarExport({ s, mutate }: { s: SettingsDTO; mutate: () => unknown }) {
  const toast = useToast();
  const origin = useClientValue(() => window.location.origin, "");
  const url = s.calendarFeedPath ? `${origin}${s.calendarFeedPath}` : null;
  const set = async (enabled: boolean) => {
    try {
      await api("/api/calendar", { method: "POST", json: { enabled } });
      await mutate();
      toast(enabled ? (url ? "New link created — the old one stopped working" : "Subscription link created") : "Subscription link turned off");
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Group id="calendar" title="Calendar export" description="See your deadlines in Apple Calendar, Google Calendar or Outlook.">
      <div className="space-y-3">
        {url ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Input readOnly value={url} aria-label="Subscription link" className="min-w-0 flex-1 font-mono text-small" onFocus={(e) => e.target.select()} />
              <Button onClick={() => navigator.clipboard.writeText(url).then(() => toast("Link copied"))}>Copy</Button>
            </div>
            <p className="text-small text-ink-3">
              Add it as a <em>subscribed</em> calendar (Google: Other calendars → From URL; Apple: File → New Calendar Subscription). It updates as your tasks change. The link is private — anyone who has it can see your deadlines.
              {origin.includes("localhost") && " While Due Reminder runs only on this computer, calendar apps on other devices can’t reach this link."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => set(true)}>
                Make a new link
              </Button>
              <Button size="sm" variant="ghost" onClick={() => set(false)}>
                Turn off
              </Button>
            </div>
          </>
        ) : (
          <Button onClick={() => set(true)} disabled={s.user.isDemo}>
            Create a subscription link
          </Button>
        )}
        <p className="text-small text-ink-3">
          Or{" "}
          <a href="/api/calendar/download" className="text-accent-text hover:underline">
            download an .ics file
          </a>{" "}
          once.
        </p>
      </div>
    </Group>
  );
}

function Sync({ s, save }: { s: SettingsDTO; save: ReturnType<typeof useSave> }) {
  return (
    <Group id="sync" title="Sync" description="How often connected sources are checked.">
      <div className="space-y-4">
        <Field label="Check sources">
          {(id) => (
            <Select id={id} className="w-auto" value={s.syncIntervalMinutes} onChange={(e) => save({ syncIntervalMinutes: Number(e.target.value) })}>
              <option value={15}>every 15 minutes</option>
              <option value={30}>every 30 minutes</option>
              <option value={60}>every hour</option>
              <option value={180}>every 3 hours</option>
              <option value={360}>every 6 hours</option>
              <option value={0}>only when I press Sync</option>
            </Select>
          )}
        </Field>
        <Field label="Add found items without review when at least" hint="Applies to emails, websites and syllabi. Canvas and Gradescope data is always applied directly.">
          {(id) => (
            <Select id={id} className="w-auto" value={s.autoImportThreshold} onChange={(e) => save({ autoImportThreshold: Number(e.target.value) })}>
              <option value={0.7}>70% sure</option>
              <option value={0.8}>80% sure</option>
              <option value={0.9}>90% sure</option>
              <option value={1}>never — always ask me</option>
            </Select>
          )}
        </Field>
        <Note>
          <p className="font-medium text-ink">What keeps running</p>
          <p className="mt-1">
            Syncing and reminders run on the Due Reminder server ({s.capabilities.schedulerMode}). They keep working with this tab closed. They stop while that server is stopped — for a copy running on your laptop, that means when the laptop sleeps or is shut down. Missed reminders are sent once when it starts again (only the most recent one per deadline).
          </p>
        </Note>
      </div>
    </Group>
  );
}

function Courses() {
  const { courses } = useAppData();
  return (
    <Group id="courses" title="Courses" description="Colour, mute, archive and reminders are in each course’s settings.">
      {courses.length === 0 ? (
        <p className="text-small text-ink-3">No courses yet.</p>
      ) : (
        <ul className="border-y border-line">
          {courses.map((c) => (
            <li key={c.id} className="border-b border-line last:border-0">
              <Link href={`/courses/${c.id}`} className="flex items-center gap-3 py-2 hover:bg-subtle/70">
                <CourseDot color={c.color} />
                <span className="text-body text-ink">{c.code}</span>
                <span className="min-w-0 flex-1 truncate text-small text-ink-3">{c.name}</span>
                <span className="text-meta text-ink-3">{[c.archived && "archived", c.muted && "muted", `${c.taskCount} tasks`].filter(Boolean).join(" · ")}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Group>
  );
}

function Privacy({ s, save }: { s: SettingsDTO; save: ReturnType<typeof useSave> }) {
  const [danger, setDanger] = useState<null | "tasks" | "account">(null);
  const [typed, setTyped] = useState("");
  const toast = useToast();
  return (
    <Group id="privacy" title="Privacy and data" description="Your data stays in this Due Reminder’s database. Integration secrets are encrypted.">
      <div className="space-y-5">
        {s.capabilities.aiConfigured ? (
          <Switch
            checked={s.allowAiProcessing}
            onChange={(v) => save({ allowAiProcessing: v })}
            label="Let AI help read syllabi and course pages"
            description={`Only text you import as a syllabus or a course website is sent to ${s.capabilities.aiModel ?? "the configured AI provider"}, and its suggestions are marked “suggested by AI” for your review. Email content is never sent.`}
          />
        ) : (
          <p className="text-small text-ink-3">No AI provider is configured on this server: syllabi, emails and pages are read with deterministic rules only.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <a href="/api/privacy/export" className="inline-flex h-8 items-center rounded-control border border-line-strong bg-surface px-3 text-body font-medium text-ink hover:bg-subtle">
            Download all my data (JSON)
          </a>
          <Button variant="danger" onClick={() => setDanger("tasks")}>
            Delete all tasks…
          </Button>
          {!s.user.isDemo && (
            <Button variant="danger" onClick={() => setDanger("account")}>
              Delete my account…
            </Button>
          )}
        </div>
      </div>
      <Dialog
        open={!!danger}
        onClose={() => {
          setDanger(null);
          setTyped("");
        }}
        title={danger === "account" ? "Delete your account?" : "Delete all tasks?"}
        description={danger === "account" ? "Your account, tasks, courses, connections and notifications are deleted permanently. Google access is revoked. This can’t be undone." : "Every task, course, import and notification is deleted. Your account, settings and connections stay. This can’t be undone."}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDanger(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={typed !== "delete"}
              onClick={async () => {
                try {
                  if (danger === "account") {
                    await api("/api/account", { method: "DELETE" });
                    window.location.assign("/");
                  } else {
                    await api("/api/privacy/delete-tasks", { method: "POST" });
                    await refreshAll();
                    toast("All tasks deleted");
                    setDanger(null);
                  }
                } catch (e) {
                  toast.error(e);
                }
              }}
            >
              {danger === "account" ? "Delete account" : "Delete all tasks"}
            </Button>
          </>
        }
      >
        <Field label="Type “delete” to confirm">{(id) => <Input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}</Field>
      </Dialog>
    </Group>
  );
}

export default function SettingsPage() {
  const { data: s, error, mutate } = useApi<SettingsDTO>("/api/settings");
  const save = useSave(mutate);
  return (
    <div className="mx-auto max-w-[920px]">
      <PageTitle title="Settings" />
      <nav aria-label="Settings sections" className="-mx-1 mb-6 flex gap-1 overflow-x-auto px-1 pb-1 text-small lg:hidden">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="shrink-0 rounded-control border border-line px-2.5 py-1 text-ink-2 hover:bg-subtle">
            {label}
          </a>
        ))}
      </nav>
      {error && <p className="text-danger">{(error as Error).message}</p>}
      {!s && !error && <Skeleton rows={8} />}
      {s && (
        <>
          <Account s={s} save={save} />
          <Appearance />
          <Term s={s} save={save} />
          <Notifications s={s} save={save} />
          <CalendarExport s={s} mutate={mutate} />
          <Sync s={s} save={save} />
          <Courses />
          <Privacy s={s} save={save} />
        </>
      )}
    </div>
  );
}
