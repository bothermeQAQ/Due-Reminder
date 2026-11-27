"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import type { CourseDTO, SettingsDTO, TermDTO } from "@/lib/types";
import { Badge, Button, Card, ErrorText, Input, Label, ListSkeleton, Select, Spinner, Toggle, useToast } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";

const PRESET_OFFSETS = [
  { m: 10080, label: "7 days before" },
  { m: 4320, label: "3 days before" },
  { m: 1440, label: "24 hours before" },
  { m: 720, label: "12 hours before" },
  { m: 60, label: "1 hour before" },
];

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function useSave() {
  const toast = useToast();
  return async (patch: Record<string, unknown>, msg = "Saved") => {
    try {
      await api("/api/settings", { method: "PATCH", json: patch });
      await refreshAll();
      toast("ok", msg);
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
}

function Reminders({ s }: { s: SettingsDTO }) {
  const save = useSave();
  const [custom, setCustom] = useState("");
  const offsets = s.reminderOffsets;
  const toggle = (m: number, on: boolean) => save({ reminderOffsets: on ? [...offsets, m] : offsets.filter((x) => x !== m) });
  const customOnes = offsets.filter((o) => !PRESET_OFFSETS.some((p) => p.m === o));
  return (
    <Card title="Reminders" subtitle="Each reminder fires once per deadline (and again if the deadline changes). Completed, submitted and cancelled tasks are skipped.">
      <div className="grid gap-1 sm:grid-cols-2">
        {PRESET_OFFSETS.map((p) => (
          <Toggle key={p.m} checked={offsets.includes(p.m)} onChange={(v) => toggle(p.m, v)} label={p.label} />
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="custom-off">Custom (minutes before)</Label>
          <Input id="custom-off" type="number" min={5} max={43200} value={custom} onChange={(e) => setCustom(e.target.value)} className="w-40" />
        </div>
        <Button
          onClick={() => {
            const n = Number(custom);
            if (n >= 5) save({ reminderOffsets: [...offsets, n] });
            setCustom("");
          }}
        >
          Add
        </Button>
        {customOnes.map((o) => (
          <Badge key={o}>
            {o} min{" "}
            <button className="ml-1 text-slate-500" onClick={() => toggle(o, false)} aria-label={`Remove ${o} minute reminder`}>
              ×
            </button>
          </Badge>
        ))}
      </div>
      <div className="mt-4 grid gap-1 sm:grid-cols-2">
        <Toggle checked={s.overdueAlerts} onChange={(v) => save({ overdueAlerts: v })} label="Overdue alerts" />
        <Toggle checked={s.changeAlerts} onChange={(v) => save({ changeAlerts: v })} label="Deadline change alerts" />
        <Toggle checked={s.newTaskAlerts} onChange={(v) => save({ newTaskAlerts: v })} label="New task alerts" />
        <Toggle checked={s.digestEnabled} onChange={(v) => save({ digestEnabled: v })} label="Daily academic digest" />
      </div>
      {s.digestEnabled && (
        <div className="mt-2 w-48">
          <Label htmlFor="digest-hour">Digest time</Label>
          <Select id="digest-hour" value={s.digestHour} onChange={(e) => save({ digestHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {`${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}`}
              </option>
            ))}
          </Select>
        </div>
      )}
    </Card>
  );
}

function Channels({ s }: { s: SettingsDTO }) {
  const save = useSave();
  const toast = useToast();
  const [email, setEmail] = useState(s.notificationEmail ?? s.user.email);
  const [pushState, setPushState] = useState<string>("");
  const enablePush = async () => {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("This browser doesn't support Web Push.");
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error("Notification permission was not granted.");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(s.capabilities.vapidPublicKey!) });
      await api("/api/push", { method: "POST", json: sub.toJSON() });
      await save({ channels: { ...s.channels, push: true } }, "Push notifications enabled on this browser");
      setPushState("subscribed");
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  return (
    <Card title="Notification channels">
      <Toggle checked label="In-app notifications" description="Always on — see the Notifications page." onChange={() => {}} disabled />
      <Toggle
        checked={s.channels.email}
        disabled={!s.capabilities.emailConfigured || s.user.isDemo}
        onChange={(v) => save({ channels: { ...s.channels, email: v } })}
        label="Email"
        description={s.capabilities.emailConfigured ? "Sent via the server's SMTP provider." : "Not configured on this server (SMTP_* variables)."}
      />
      {s.channels.email && (
        <div className="ml-7 flex max-w-md gap-2">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Notification email" />
          <Button onClick={() => save({ notificationEmail: email })}>Save</Button>
        </div>
      )}
      <Toggle
        checked={s.channels.push}
        disabled={!s.capabilities.pushConfigured || s.user.isDemo}
        onChange={(v) => (v ? enablePush() : save({ channels: { ...s.channels, push: false } }))}
        label="Browser push"
        description={s.capabilities.pushConfigured ? `Works with the tab closed. ${s.pushSubscriptions} browser(s) subscribed${pushState ? " (this one included)" : ""}.` : "Not configured on this server (VAPID keys)."}
      />
      {s.user.isDemo && <p className="mt-2 text-xs text-amber-700">Demo accounts only receive in-app notifications.</p>}
    </Card>
  );
}

function Terms({ s }: { s: SettingsDTO }) {
  const save = useSave();
  const toast = useToast();
  const { data, mutate } = useApi<{ terms: TermDTO[]; presets: Array<TermDTO & { id: string; school: string }> }>("/api/terms");
  const [custom, setCustom] = useState({ name: "", startDate: "", endDate: "", week1Start: "", finalsStart: "", finalsEnd: "" });
  const [err, setErr] = useState<unknown>(null);
  const add = async (body: Record<string, unknown>) => {
    setErr(null);
    try {
      await api("/api/terms", { method: "POST", json: body });
      await mutate();
      await refreshAll();
      toast("ok", "Term added and set as current");
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <Card title="Academic term" subtitle="Used to resolve “Week 5”, “finals week”, recurring deadlines and dates without a year.">
      {!data ? (
        <Spinner />
      ) : (
        <div className="space-y-3">
          <div className="max-w-md">
            <Label htmlFor="cur-term">Current term</Label>
            <Select id="cur-term" value={s.currentTermId ?? ""} onChange={(e) => save({ currentTermId: e.target.value || null })}>
              <option value="">None</option>
              {data.terms.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.startDate} → {t.endDate}
                  {t.week1Start ? `, week 1 = ${t.week1Start}` : ""})
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.presets
              .filter((p) => !data.terms.some((t) => t.name === p.name))
              .map((p) => (
                <Button key={p.id} size="sm" onClick={() => add({ presetId: p.id })}>
                  + {p.school} {p.name}
                </Button>
              ))}
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-medium">Custom term (other schools)</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {(["name", "startDate", "endDate", "week1Start", "finalsStart", "finalsEnd"] as const).map((k) => (
                <div key={k}>
                  <Label htmlFor={`t-${k}`}>{{ name: "Name", startDate: "Start", endDate: "End", week1Start: "Monday of week 1", finalsStart: "Finals start", finalsEnd: "Finals end" }[k]}</Label>
                  <Input id={`t-${k}`} type={k === "name" ? "text" : "date"} value={custom[k]} onChange={(e) => setCustom({ ...custom, [k]: e.target.value })} />
                </div>
              ))}
            </div>
            <Button className="mt-2" size="sm" onClick={() => add({ ...custom, week1Start: custom.week1Start || null, finalsStart: custom.finalsStart || null, finalsEnd: custom.finalsEnd || null })}>
              Add custom term
            </Button>
          </details>
          <ErrorText error={err} />
        </div>
      )}
    </Card>
  );
}

function Courses() {
  const toast = useToast();
  const { data: courses, mutate } = useApi<CourseDTO[]>("/api/courses");
  const patch = async (id: string, body: Record<string, unknown>) => {
    try {
      await api(`/api/courses/${id}`, { method: "PATCH", json: body });
      mutate();
      refreshAll();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  const merge = async (from: CourseDTO, intoId: string) => {
    if (!intoId || !confirm(`Merge ${from.code} into the selected course? Its tasks move over.`)) return;
    await api(`/api/courses/${from.id}/merge`, { method: "POST", json: { into: intoId } });
    mutate();
    refreshAll();
  };
  return (
    <Card title="Courses" subtitle="Rename, recolor, mute reminders, or merge duplicates (e.g. a Canvas code and a Gradescope name).">
      {!courses ? (
        <Spinner />
      ) : courses.length === 0 ? (
        <p className="text-sm text-slate-500">Courses appear automatically when you import or sync.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {courses.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
              <input type="color" value={c.color} onChange={(e) => patch(c.id, { color: e.target.value })} className="h-7 w-7 cursor-pointer rounded border border-slate-200" aria-label={`Color for ${c.code}`} />
              <Input defaultValue={c.code} onBlur={(e) => e.target.value !== c.code && patch(c.id, { code: e.target.value })} className="w-28" aria-label="Course code" />
              <Input defaultValue={c.name ?? ""} onBlur={(e) => e.target.value !== (c.name ?? "") && patch(c.id, { name: e.target.value || null })} className="min-w-40 flex-1" placeholder="Course name" aria-label="Course name" />
              <span className="text-xs text-slate-500">{c.taskCount} tasks</span>
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={c.muted} onChange={(e) => patch(c.id, { muted: e.target.checked })} /> Mute reminders
              </label>
              {courses.length > 1 && (
                <Select className="w-auto text-xs" value="" onChange={(e) => merge(c, e.target.value)} aria-label={`Merge ${c.code} into`}>
                  <option value="">Merge into…</option>
                  {courses
                    .filter((o) => o.id !== c.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.code}
                      </option>
                    ))}
                </Select>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Privacy({ s }: { s: SettingsDTO }) {
  const save = useSave();
  const router = useRouter();
  const toast = useToast();
  return (
    <Card title="Privacy & data">
      <Toggle
        checked={s.allowAiProcessing}
        disabled={!s.capabilities.aiConfigured}
        onChange={(v) => save({ allowAiProcessing: v, ...(v ? {} : { allowAiForGmail: false }) })}
        label="Allow AI-assisted extraction for uploaded syllabi, pages and emails"
        description={s.capabilities.aiConfigured ? `Text is sent to ${s.capabilities.aiModel} only when you import; AI suggestions are always reviewed by you. Off = rule-based parsing only.` : "Not configured on this server — rule-based parsing only."}
      />
      <Toggle
        checked={s.allowAiForGmail}
        disabled={!s.capabilities.aiConfigured || !s.allowAiProcessing}
        onChange={(v) => save({ allowAiForGmail: v })}
        label="Also allow AI processing of Gmail content"
        description="Separate consent required by Google's Limited Use policy. Gmail data is never used to train models."
      />
      <div className="mt-4 flex flex-wrap gap-2">
        <a href="/api/privacy/export" className="inline-flex h-9 items-center rounded-md border border-slate-300 px-3.5 text-sm font-medium hover:bg-slate-50">
          Export my data (JSON)
        </a>
        <Button
          variant="secondary"
          onClick={async () => {
            if (!confirm("Delete all tasks, courses, imports and notifications? Connections and settings are kept.")) return;
            await api("/api/privacy/delete-tasks", { method: "POST" });
            await refreshAll();
            toast("ok", "All task data deleted");
          }}
        >
          Delete all task data
        </Button>
        <Button
          variant="danger"
          onClick={async () => {
            if (!confirm("Permanently delete your account and all data? Google access will be revoked. This cannot be undone.")) return;
            await api("/api/account", { method: "DELETE" });
            router.push("/");
          }}
        >
          Delete account
        </Button>
      </div>
    </Card>
  );
}

function TimezoneCard({ s }: { s: SettingsDTO }) {
  const save = useSave();
  const [tz, setTz] = useState(s.user.timezone);
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [s.user.timezone];
  return (
    <Card title="Profile & timezone">
      <div className="flex max-w-md flex-wrap items-end gap-2">
        <div className="flex-1">
          <Label htmlFor="tz">Timezone</Label>
          <Select id="tz" value={tz} onChange={(e) => setTz(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        </div>
        <Button onClick={() => save({ timezone: tz }, "Timezone updated")} disabled={tz === s.user.timezone}>
          Save
        </Button>
      </div>
      <p className="mt-2 text-xs text-slate-500">All deadlines are stored as exact instants and displayed in this timezone (DST handled).</p>
    </Card>
  );
}

export default function SettingsPage() {
  const { data: s, error } = useApi<SettingsDTO>("/api/settings");
  const save = useSave();
  if (error) return <p className="text-red-600">{(error as Error).message}</p>;
  if (!s) return <ListSkeleton rows={6} />;
  const sections = [
    { id: "profile", label: "Profile & timezone" },
    { id: "term", label: "Academic term" },
    { id: "reminders", label: "Reminders" },
    { id: "channels", label: "Notification channels" },
    { id: "sync", label: "Synchronization" },
    { id: "courses", label: "Courses" },
    { id: "privacy", label: "Privacy & data" },
  ];
  return (
    <>
      <PageHeader title="Settings" description={s.user.isDemo ? "Demo account — changes are saved in your sandbox only." : s.user.email} />
      <div className="lg:grid lg:grid-cols-[12rem_1fr] lg:gap-8">
        <nav className="sticky top-6 hidden self-start lg:block" aria-label="Settings sections">
          <ul className="space-y-0.5">
            {sections.map((x) => (
              <li key={x.id}>
                <a href={`#${x.id}`} className="block rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-slate-600 hover:bg-white hover:text-slate-900">
                  {x.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      <div className="min-w-0 space-y-5 [&>div]:scroll-mt-6">
        <div id="profile"><TimezoneCard key={s.user.timezone} s={s} /></div>
        <div id="term"><Terms s={s} /></div>
        <div id="reminders"><Reminders s={s} /></div>
        <div id="channels"><Channels s={s} /></div>
        <div id="sync">
        <Card title="Synchronization">
          <div className="grid max-w-xl gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="sync-int">Background sync</Label>
              <Select id="sync-int" value={s.syncIntervalMinutes} onChange={(e) => save({ syncIntervalMinutes: Number(e.target.value) })}>
                {[0, 30, 60, 180, 360, 720, 1440].map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? "Off (manual only)" : m < 60 ? `Every ${m} min` : `Every ${m / 60} h`}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="thr">Auto-import confidence</Label>
              <Select id="thr" value={s.autoImportThreshold} onChange={(e) => save({ autoImportThreshold: Number(e.target.value) })}>
                {[0.7, 0.8, 0.9, 1].map((v) => (
                  <option key={v} value={v}>
                    {v === 1 ? "Review everything unstructured" : `≥ ${Math.round(v * 100)}% imports automatically`}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Background jobs run via: {s.capabilities.schedulerMode}. Platform data (Canvas, saved Gradescope pages) is applied directly; items extracted from emails and pages below the threshold wait in Import &amp; review.
          </p>
        </Card>
        </div>
        <div id="courses"><Courses /></div>
        <div id="privacy"><Privacy s={s} /></div>
      </div>
      </div>
    </>
  );
}
