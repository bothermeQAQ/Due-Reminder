"use client";
import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { MoreHorizontal } from "lucide-react";
import { ApiClientError, api, useApi } from "@/lib/api";
import type { StaffActionDTO, StaffMemberDTO, StaffRoomDTO } from "@/lib/chat-types";
import { untilLabel } from "@/lib/chat";
import { SEASON_LABELS, datesFitTerm, type TermSeason } from "@/lib/chat-policy";
import { Button, Checkbox, Dialog, Empty, ErrorText, Field, IconButton, Input, LinkButton, Menu, SectionHeading, Select, LoadError, Skeleton, Textarea, cn, useToast, type MenuItem } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useStaffOverview } from "@/components/admin/AdminNav";
import { Ago, refreshStaffCounts } from "@/components/admin/bits";

const PHASE: Record<string, string> = { open: "Open", ended: "Term ended", closed: "Read-only", archived: "Archived" };
const STATUS: Record<string, string> = { active: "", left: "Left", removed: "Removed", banned: "Banned" };

type MemberAction =
  | { type: "silence"; hours: number }
  | { type: "unsilence" }
  | { type: "remove" | "ban"; reason: string | null; removeMessages: boolean }
  | { type: "unban" }
  | { type: "rename"; name: string }
  | { type: "role"; role: "member" | "moderator" };

function Settings({ room, onSaved }: { room: StaffRoomDTO; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    courseTitle: room.courseTitle ?? "",
    termLabel: room.baseTermLabel,
    startsOn: room.startsOn ?? "",
    endsOn: room.endsOn,
    status: room.status,
    verificationNote: room.verificationNote ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const outOfOrder = !!f.endsOn && f.startsOn > f.endsOn;
  const moved = f.startsOn !== (room.startsOn ?? "") || f.endsOn !== room.endsOn;
  const misfit = moved && !!f.endsOn && !outOfOrder && !datesFitTerm(room.termSeason, room.termYear, f.startsOn || null, f.endsOn);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/chats/rooms/${room.id}`, {
        method: "PATCH",
        json: {
          courseTitle: f.courseTitle || null,
          termLabel: f.termLabel,
          startsOn: f.startsOn || null,
          endsOn: f.endsOn,
          status: f.status,
          verificationNote: f.verificationNote || null,
        },
      });
      toast("Saved");
      onSaved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Title">{(id) => <Input id={id} value={f.courseTitle} onChange={set("courseTitle")} maxLength={160} />}</Field>
      <Field label="Term name">{(id) => <Input id={id} value={f.termLabel} onChange={set("termLabel")} maxLength={60} />}</Field>
      <Field label="First day">{(id) => <Input id={id} type="date" value={f.startsOn} onChange={set("startsOn")} />}</Field>
      <Field label="Last day of term" error={outOfOrder ? "Choose a date on or after the first day." : misfit ? `These dates don’t fit ${SEASON_LABELS[room.termSeason as TermSeason]} ${room.termYear}.` : undefined}>{(id) => <Input id={id} type="date" value={f.endsOn} onChange={set("endsOn")} />}</Field>
      <Field label="Status" hint={f.status !== "open" && room.status === "open" ? "Waiting requests expire." : undefined}>
        {(id) => (
          <Select id={id} value={f.status} onChange={set("status")} className="w-full">
            <option value="open">Open</option>
            <option value="closed">Read-only</option>
            <option value="archived">Archived</option>
          </Select>
        )}
      </Field>
      <Field label="How enrollment is confirmed" className="sm:col-span-2">
        {(id) => <Textarea id={id} rows={2} maxLength={300} value={f.verificationNote} onChange={set("verificationNote")} />}
      </Field>
      <ErrorText error={error} className="sm:col-span-2" />
      <div className="sm:col-span-2">
        <Button variant="primary" onClick={save} loading={busy}>
          Save
        </Button>
      </div>
    </div>
  );
}

function Notes({ room, onSaved, pinnedOnly }: { room: StaffRoomDTO; onSaved: () => void; pinnedOnly?: boolean }) {
  const toast = useToast();
  const [pinned, setPinned] = useState(room.pinnedNotice ?? "");
  const [note, setNote] = useState(room.verificationNote ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/chats/rooms/${room.id}/notes`, { method: "PATCH", json: pinnedOnly ? { pinnedNotice: pinned.trim() || null } : { pinnedNotice: pinned.trim() || null, verificationNote: note.trim() || null } });
      toast("Saved");
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <Field label="Pinned notice">{(id) => <Textarea id={id} rows={2} maxLength={280} value={pinned} onChange={(e) => setPinned(e.target.value)} />}</Field>
      {!pinnedOnly && (
        <Field label="How enrollment is confirmed" hint="Students see this while they wait.">
          {(id) => <Textarea id={id} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      )}
      <Button onClick={save} loading={busy}>
        Save
      </Button>
    </div>
  );
}

function EndDialog({ member, kind, onClose, onConfirm }: { member: StaffMemberDTO; kind: "remove" | "ban"; onClose: () => void; onConfirm: (a: MemberAction) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [wipe, setWipe] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={kind === "ban" ? `Ban ${member.name} from this chat?` : `Remove ${member.name}?`}
      description={kind === "ban" ? "They can’t ask to join this chat again." : "They can ask to join again after 24 hours."}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm({ type: kind, reason: reason.trim() || null, removeMessages: wipe });
              setBusy(false);
            }}
          >
            {kind === "ban" ? "Ban" : "Remove"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Reason (staff only)">{(id) => <Input id={id} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}</Field>
        <Checkbox checked={wipe} onChange={setWipe} label="Also remove their messages" />
      </div>
    </Dialog>
  );
}

function RenameDialog({ member, onClose, onConfirm }: { member: StaffMemberDTO; onClose: () => void; onConfirm: (a: MemberAction) => Promise<void> }) {
  const [name, setName] = useState(member.name);
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title="Change display name"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={name.trim().length < 2 || name.trim() === member.name} onClick={() => onConfirm({ type: "rename", name: name.trim() })}>
            Save
          </Button>
        </>
      }
    >
      <Field label="Display name">{(id) => <Input id={id} value={name} maxLength={32} onChange={(e) => setName(e.target.value)} data-autofocus />}</Field>
    </Dialog>
  );
}

function Members({ room, admin, onChange }: { room: StaffRoomDTO; admin: boolean; onChange: () => void }) {
  const toast = useToast();
  const { tz, user } = useAppData();
  const { data, error, mutate } = useApi<{ members: StaffMemberDTO[] }>(`/api/admin/chats/rooms/${room.id}/members`);
  const [ending, setEnding] = useState<{ m: StaffMemberDTO; kind: "remove" | "ban" } | null>(null);
  const [renaming, setRenaming] = useState<StaffMemberDTO | null>(null);
  const [showPast, setShowPast] = useState(false);
  const act = async (m: StaffMemberDTO, a: MemberAction) => {
    try {
      await api(`/api/admin/chats/rooms/${room.id}/members/${m.id}`, { method: "POST", json: a });
      toast("Done");
      setEnding(null);
      setRenaming(null);
      await mutate();
      onChange();
    } catch (e) {
      toast.error(e);
    }
  };
  const all = data?.members ?? [];
  const active = all.filter((m) => m.status === "active");
  const past = all.filter((m) => m.status !== "active");
  const row = (m: StaffMemberDTO) => {
    const self = m.email.toLowerCase() === user.email.toLowerCase();
    const items: Array<MenuItem | "divider"> = [];
    if (!self && (admin || m.role !== "moderator")) {
      if (m.status === "active") {
        if (m.silencedUntil && new Date(m.silencedUntil) > new Date()) items.push({ label: "Resume messages", onSelect: () => act(m, { type: "unsilence" }) });
        else items.push({ label: "Pause for 24 hours", onSelect: () => act(m, { type: "silence", hours: 24 }) }, { label: "Pause for 7 days", onSelect: () => act(m, { type: "silence", hours: 168 }) });
        items.push({ label: "Change display name…", onSelect: () => setRenaming(m) });
        if (admin) items.push({ label: m.role === "moderator" ? "Make member" : "Make moderator", onSelect: () => act(m, { type: "role", role: m.role === "moderator" ? "member" : "moderator" }) });
        items.push("divider", { label: "Remove…", danger: true, onSelect: () => setEnding({ m, kind: "remove" }) }, { label: "Ban from chat…", danger: true, onSelect: () => setEnding({ m, kind: "ban" }) });
      } else if (m.status === "banned") items.push({ label: "Lift ban", onSelect: () => act(m, { type: "unban" }) });
      else items.push({ label: "Ban from chat…", danger: true, onSelect: () => setEnding({ m, kind: "ban" }) });
    }
    return (
      <li key={m.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-0">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium text-ink">{m.name}</span>
            {m.role === "moderator" && <span className="text-meta font-medium text-accent-text">Moderator</span>}
            {STATUS[m.status] && <span className="text-meta text-ink-3">{STATUS[m.status]}</span>}
            {m.silencedUntil && new Date(m.silencedUntil) > new Date() && <span className="text-meta text-warn">Paused until {untilLabel(m.silencedUntil, tz)}</span>}
          </p>
          <p className="truncate text-meta text-ink-3">
            <span className="select-all">{m.email}</span> · {m.verifiedVia === "canvas" ? "Canvas" : m.verifiedVia === "staff" ? "Added by staff" : "Reviewed"} · joined <Ago iso={m.joinedAt} />
            {m.endedReason ? ` · ${m.endedReason}` : ""}
          </p>
        </div>
        {items.length > 0 && (
          <Menu
            label={`Actions for ${m.name}`}
            items={items}
            trigger={(p) => (
              <IconButton label={`Actions for ${m.name}`} size="sm" {...p}>
                <MoreHorizontal className="h-4 w-4" />
              </IconButton>
            )}
          />
        )}
      </li>
    );
  };
  return (
    <>
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={3} />}
      {data && active.length === 0 && <p className="py-3 text-body text-ink-3">No members</p>}
      <ul>{active.map(row)}</ul>
      {past.length > 0 && (
        <button type="button" className="mt-2 text-small font-medium text-accent-text hover:underline" onClick={() => setShowPast((v) => !v)} aria-expanded={showPast}>
          {showPast ? "Hide" : "Show"} {past.length} former {past.length === 1 ? "member" : "members"}
        </button>
      )}
      {showPast && <ul className="mt-2">{past.map(row)}</ul>}
      {ending && <EndDialog member={ending.m} kind={ending.kind} onClose={() => setEnding(null)} onConfirm={(a) => act(ending.m, a)} />}
      {renaming && <RenameDialog member={renaming} onClose={() => setRenaming(null)} onConfirm={(a) => act(renaming, a)} />}
    </>
  );
}

export default function AdminChatPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const { data: overview } = useStaffOverview();
  const admin = !!overview?.admin;
  const { data: room, error, mutate } = useApi<StaffRoomDTO>(`/api/admin/chats/rooms/${id}`);
  const { data: log, mutate: refreshLog } = useApi<{ actions: StaffActionDTO[] }>(admin ? `/api/admin/chats/log?roomId=${id}` : null);
  const [reverifying, setReverifying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [membersKey, setMembersKey] = useState(0);
  const refresh = () => {
    void mutate();
    if (admin) void refreshLog();
    refreshStaffCounts();
  };

  if (error instanceof ApiClientError && [403, 404].includes(error.status)) return <Empty action={<LinkButton href="/admin/chats">Chats</LinkButton>}>This chat isn’t available.</Empty>;
  if (error && !room) return <LoadError error={error} retry={() => mutate()} />;
  if (!room) return <Skeleton rows={6} />;
  const reverify = async () => {
    setConfirming(true);
    try {
      const r = await api<{ members: number }>(`/api/admin/chats/rooms/${room.id}/reverify`, { method: "POST" });
      toast(`Asked ${r.members} ${r.members === 1 ? "member" : "members"} to confirm`);
      setReverifying(false);
      setMembersKey((k) => k + 1);
      refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setConfirming(false);
    }
  };
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-title font-semibold tracking-[-0.02em] text-ink">
            {room.courseCode}
            {room.courseTitle && <span className="ml-2 text-section font-normal text-ink-3">{room.courseTitle}</span>}
          </h2>
          <p className="text-body text-ink-3">
            {room.termLabel} · {room.school} · <span className={cn(room.phase === "open" ? "text-leaf" : "text-ink-3")}>{PHASE[room.phase]}</span> · {room.members} {room.members === 1 ? "member" : "members"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {room.pending > 0 && (
            <Link href={`/admin/requests?room=${room.id}`} className="inline-flex h-8 items-center rounded-control px-3 text-body font-semibold text-accent-text hover:bg-accent-soft">
              {room.pending} waiting
            </Link>
          )}
          {admin && room.phase === "open" && (
            <Button variant="ghost" onClick={() => setReverifying(true)}>
              Ask members to confirm
            </Button>
          )}
        </div>
      </div>

      <SectionHeading className="pt-0">Members</SectionHeading>
      <Members key={room.id + membersKey} room={room} admin={admin} onChange={refresh} />

      <SectionHeading className="mt-6">{admin ? "Chat settings" : "Notices"}</SectionHeading>
      {admin ? <Settings key={room.id + room.endsOn + room.status} room={room} onSaved={refresh} /> : <Notes key={room.id} room={room} onSaved={refresh} />}
      {admin && (
        <>
          <SectionHeading className="mt-6">Pinned notice</SectionHeading>
          <Notes key={room.id} room={room} onSaved={refresh} pinnedOnly />
        </>
      )}

      {admin && !!log?.actions.length && (
        <>
          <SectionHeading className="mt-6">Activity</SectionHeading>
          <ul>
            {log.actions.slice(0, 30).map((a) => (
              <li key={a.id} className="border-b border-line py-2 text-small last:border-0">
                <span className="text-ink">{a.action}</span>
                {a.target && <span className="text-ink-2"> · {a.target}</span>}
                {a.detail && <span className="text-ink-3"> · {a.detail}</span>}
                <span className="text-ink-3">
                  {" "}
                  · {a.actor ?? "Former staff"} · <Ago iso={a.createdAt} />
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <Dialog
        open={reverifying}
        onClose={() => setReverifying(false)}
        size="sm"
        title="Ask members to confirm enrollment?"
        description="Everyone, including moderators, loses access until approved again. Former members must reapply."
        footer={
          <>
            <Button variant="ghost" onClick={() => setReverifying(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={reverify} loading={confirming}>
              Require review
            </Button>
          </>
        }
      />
    </div>
  );
}
