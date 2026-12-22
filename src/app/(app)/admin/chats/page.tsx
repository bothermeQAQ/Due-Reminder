"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { api, useApi } from "@/lib/api";
import type { StaffInstitutionDTO, StaffRoomDTO } from "@/lib/chat-types";
import { SEASON_LABELS, TERM_SEASONS, datesFitTerm, upcomingTermYear, type TermSeason } from "@/lib/chat-policy";
import { Button, Dialog, Empty, ErrorText, Field, Input, Select, LoadError, Skeleton, Textarea, cn } from "@/components/ui";
import { useStaffOverview } from "@/components/admin/AdminNav";
import { Ago } from "@/components/admin/bits";

const PHASE: Record<string, string> = { open: "Open", ended: "Term ended", closed: "Read-only", archived: "Archived" };

function NewChatDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { data, error: schoolsError, mutate } = useApi<{ schools: StaffInstitutionDTO[] }>(open ? "/api/admin/chats/schools" : null);
  const schools = data?.schools.filter((s) => s.status === "active") ?? [];
  const [f, setF] = useState({ institutionId: "", courseCode: "", courseTitle: "", section: "", termSeason: "" as TermSeason | "", termYear: "", termLabel: "", startsOn: "", endsOn: "", verificationNote: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const school = f.institutionId || schools[0]?.id || "";
  const section = f.section.trim();
  const invalidSection = section && !/^[\p{L}\p{N} ._/-]+$/u.test(section.normalize("NFKC"));
  const outOfOrder = !!f.endsOn && f.startsOn > f.endsOn;
  const misfit = !!f.termSeason && /^\d{4}$/.test(f.termYear) && !!f.endsOn && !outOfOrder && !datesFitTerm(f.termSeason, Number(f.termYear), f.startsOn || null, f.endsOn);
  const chooseTerm = (e: { target: { value: string } }) => {
    const termSeason = e.target.value as TermSeason | "";
    setF((x) => ({ ...x, termSeason, termYear: termSeason ? String(upcomingTermYear(termSeason, new Date().toLocaleDateString("en-CA"))) : x.termYear }));
  };
  const valid = schools.some((s) => s.id === school) && f.courseCode.trim().length >= 2 && !invalidSection && !!f.termSeason &&
    Number.isInteger(Number(f.termYear)) && Number(f.termYear) >= 2020 && Number(f.termYear) <= 2100 && f.endsOn && !outOfOrder && !misfit;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>("/api/admin/chats/rooms", {
        method: "POST",
        json: {
          institutionId: school,
          courseCode: f.courseCode,
          courseTitle: f.courseTitle || null,
          section: section || null,
          termSeason: f.termSeason,
          termYear: Number(f.termYear),
          termLabel: f.termLabel || null,
          startsOn: f.startsOn || null,
          endsOn: f.endsOn,
          verificationNote: f.verificationNote || null,
        },
      });
      onClose();
      router.push(`/admin/chats/${r.id}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New class chat"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={busy} disabled={!valid}>
            Create
          </Button>
        </>
      }
    >
      {schoolsError ? <ErrorText error={schoolsError} /> : data && !schools.length ? (
        <p className="text-body text-ink-2">
          Add a school first in{" "}
          <Link className="font-medium text-accent-text underline" href="/admin/schools" onClick={onClose}>
            Schools
          </Link>
          .
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="School" className="sm:col-span-2">
            {(id) => (
              <Select id={id} value={school} onChange={set("institutionId")} className="w-full">
                {schools.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Course code">{(id) => <Input id={id} value={f.courseCode} onChange={set("courseCode")} maxLength={40} data-autofocus />}</Field>
          <Field label="Section (optional)" error={invalidSection ? "Use letters, numbers, spaces or . _ / -" : undefined}>
            {(id) => <Input id={id} value={f.section} onChange={set("section")} maxLength={24} placeholder="All sections" aria-invalid={!!invalidSection} />}
          </Field>
          <Field label="Title (optional)" className="sm:col-span-2">{(id) => <Input id={id} value={f.courseTitle} onChange={set("courseTitle")} maxLength={160} />}</Field>
          <Field label="Term">
            {(id) => (
              <Select id={id} value={f.termSeason} onChange={chooseTerm} className="w-full">
                <option value="" disabled>
                  Choose
                </option>
                {TERM_SEASONS.map((s) => (
                  <option key={s} value={s}>
                    {SEASON_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Year">{(id) => <Input id={id} type="number" inputMode="numeric" min={2020} max={2100} value={f.termYear} onChange={set("termYear")} />}</Field>
          <Field label="First day (optional)">{(id) => <Input id={id} type="date" value={f.startsOn} onChange={set("startsOn")} />}</Field>
          <Field label="Last day of term" hint="Read-only 7 days later." error={outOfOrder ? "Choose a date on or after the first day." : misfit ? `These dates don’t fit ${SEASON_LABELS[f.termSeason as TermSeason]} ${f.termYear}.` : undefined}>
            {(id) => <Input id={id} type="date" min={f.startsOn} value={f.endsOn} onChange={set("endsOn")} />}
          </Field>
          <Field label="How enrollment is confirmed (optional)" hint="Students see this while they wait." className="sm:col-span-2">
            {(id) => <Textarea id={id} rows={2} maxLength={300} value={f.verificationNote} onChange={set("verificationNote")} />}
          </Field>
          <ErrorText error={error} className="sm:col-span-2" />
        </div>
      )}
    </Dialog>
  );
}

export default function AdminChatsPage() {
  const { data: overview } = useStaffOverview();
  const admin = !!overview?.admin;
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (status) params.set("status", status);
  const { data, error, mutate } = useApi<{ rooms: StaffRoomDTO[] }>(`/api/admin/chats/rooms?${params}`, { keepPreviousData: true });
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search chats" placeholder="Search chats" className="pl-8" />
        </div>
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto">
          <option value="">Open and read-only</option>
          <option value="open">Open</option>
          <option value="closed">Read-only</option>
          <option value="archived">Archived</option>
        </Select>
        {admin && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New chat
          </Button>
        )}
      </div>
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={4} />}
      {data && data.rooms.length === 0 && <Empty>No chats</Empty>}
      <ul>
        {data?.rooms.map((r) => (
          <li key={r.id}>
            <Link href={`/admin/chats/${r.id}`} className="-mx-2 flex items-center gap-4 rounded-control px-2 py-2.5 hover:bg-subtle">
              <div className="min-w-0 flex-1">
                <p className="flex items-baseline gap-2">
                  <span className="font-semibold text-ink">{r.courseCode}</span>
                  {r.courseTitle && <span className="truncate text-small text-ink-3">{r.courseTitle}</span>}
                </p>
                <p className="truncate text-meta text-ink-3">
                  {r.termLabel} · {r.school} · {r.members} {r.members === 1 ? "member" : "members"}
                  {r.lastMessageAt && (
                    <>
                      {" "}
                      · last message <Ago iso={r.lastMessageAt} />
                    </>
                  )}
                </p>
              </div>
              {r.pending > 0 && <span className="text-meta font-medium text-accent-text tnum">{r.pending} waiting</span>}
              <span className={cn("text-meta", r.phase === "open" ? "text-leaf" : "text-ink-3")}>{PHASE[r.phase]}</span>
            </Link>
          </li>
        ))}
      </ul>
      {admin && creating && <NewChatDialog open onClose={() => setCreating(false)} />}
    </div>
  );
}

