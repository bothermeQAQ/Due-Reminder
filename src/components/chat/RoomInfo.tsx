"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { MoreHorizontal, Search, X } from "lucide-react";
import { api, useApi } from "@/lib/api";
import type { ChatMemberDTO, ChatMessageDTO, ChatRoomDTO } from "@/lib/chat-types";
import { dayLabel, timeLabel, untilLabel } from "@/lib/chat";
import { Button, Dialog, ErrorText, IconButton, Input, Menu, Sheet, Switch, Textarea, cn, useToast } from "@/components/ui";
import { ContactDialog } from "./ContactDialog";

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="border-b border-line px-5 py-4 last:border-0">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-small font-semibold text-ink">{title}</h3>
        {aside && <span className="ml-auto text-meta text-ink-3">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function SearchBox({ roomId, tz }: { roomId: string; tz: string }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ChatMessageDTO[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const searchId = useRef(0);
  const run = async () => {
    const query = q.trim();
    if (query.length < 2 || busy) return;
    const id = ++searchId.current;
    setResults(null);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ messages: ChatMessageDTO[] }>(`/api/chats/${roomId}/search?q=${encodeURIComponent(query)}`);
      if (id === searchId.current) setResults(r.messages);
    } catch (e) {
      if (id === searchId.current) setError(e);
    } finally {
      if (id === searchId.current) setBusy(false);
    }
  };
  return (
    <div>
      <form
        role="search"
        className="relative"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
        <Input
          type="search"
          value={q}
          aria-label="Search messages"
          placeholder="Search messages"
          maxLength={100}
          onChange={(e) => {
            setQ(e.target.value);
            searchId.current++;
            setResults(null);
            setError(null);
            setBusy(false);
          }}
          className="pl-8"
        />
      </form>
      <ErrorText error={error} className="mt-2" />
      {busy && <p className="mt-2 text-small text-ink-3">Searching…</p>}
      {results && !busy && (
        <ul className="mt-2 divide-y divide-line">
          {results.length === 0 && <li className="py-2 text-small text-ink-3">No results</li>}
          {results.map((m) => (
            <li key={m.id} className="py-2">
              <p className="text-meta text-ink-3">
                <span className="font-medium text-ink-2">{m.author?.name}</span> · {dayLabel(m.createdAt, tz)}, {timeLabel(m.createdAt, tz)}
              </p>
              <p className="line-clamp-3 whitespace-pre-wrap text-small text-ink [overflow-wrap:anywhere]">{m.body}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PinnedEditor({ room, onSaved }: { room: ChatRoomDTO; onSaved: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(room.pinnedNotice ?? "");
  const [busy, setBusy] = useState(false);
  const changed = text.trim() !== (room.pinnedNotice ?? "");
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/chats/rooms/${room.id}/notes`, { method: "PATCH", json: { pinnedNotice: text.trim() || null } });
      toast(text.trim() ? "Pinned" : "Unpinned");
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <Textarea aria-label="Pinned notice" rows={2} maxLength={280} value={text} onChange={(e) => setText(e.target.value)} />
      {changed && (
        <Button size="sm" onClick={save} loading={busy}>
          {text.trim() ? "Save" : "Unpin"}
        </Button>
      )}
    </div>
  );
}

export function RoomInfo({ room, tz, open, onClose, onChange, onReload }: { room: ChatRoomDTO; tz: string; open: boolean; onClose: () => void; onChange: (room: ChatRoomDTO) => void; onReload: () => void }) {
  const toast = useToast();
  const { data, mutate, error } = useApi<{ members: ChatMemberDTO[] }>(open && room.access.canRead ? `/api/chats/${room.id}/members` : null, { refreshInterval: 30_000 });
  const [leaving, setLeaving] = useState(false);
  const [contact, setContact] = useState(false);
  const [busy, setBusy] = useState(false);
  const members = error ? [] : data?.members ?? [];
  const moderators = members.filter((m) => m.role === "moderator");
  const others = members.filter((m) => m.role !== "moderator");
  const rejoinNotice = room.phase === "open" ? "You may need approval to rejoin." : "You can’t rejoin while this chat is closed.";

  const setMuted = async (muted: boolean) => {
    setBusy(true);
    try {
      const next = await api<ChatRoomDTO>(`/api/chats/${room.id}/settings`, { method: "PATCH", json: { muted } });
      onChange(next);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const block = async (m: ChatMemberDTO, on: boolean) => {
    try {
      await api(`/api/chats/${room.id}/members/${m.id}/block`, { method: on ? "POST" : "DELETE" });
      toast(on ? `Blocked ${m.name}` : `Unblocked ${m.name}`);
      onReload();
      await mutate();
    } catch (e) {
      toast.error(e);
    }
  };
  const leave = async () => {
    setBusy(true);
    try {
      const next = await api<ChatRoomDTO>(`/api/chats/${room.id}/leave`, { method: "POST" });
      setLeaving(false);
      onClose();
      onChange(next);
      toast(`Left ${room.courseCode}`);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const row = (m: ChatMemberDTO) => (
    <li key={m.id} className="flex min-h-9 items-center gap-2 py-1">
      <span className={cn("min-w-0 flex-1 truncate text-body", m.blocked ? "text-ink-3" : "text-ink")}>{m.name}</span>
      {m.self && <span className="text-meta text-ink-3">You</span>}
      {m.blocked && <span className="text-meta text-ink-3">Blocked</span>}
      {m.silencedUntil && <span className="text-meta text-warn">Paused until {untilLabel(m.silencedUntil, tz)}</span>}
      {!m.self && (
        <Menu
          label={`Actions for ${m.name}`}
          items={[{ label: m.blocked ? `Unblock ${m.name}` : `Block ${m.name}`, onSelect: () => block(m, !m.blocked) }]}
          trigger={(p) => (
            <IconButton label={`Actions for ${m.name}`} size="sm" {...p}>
              <MoreHorizontal className="h-4 w-4" />
            </IconButton>
          )}
        />
      )}
    </li>
  );

  return (
    <Sheet open={open} onClose={onClose} label={`${room.courseCode} details`} width={400}>
      <div className="flex items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <h2 className="text-section font-semibold text-ink">{room.courseCode}</h2>
          <p className="text-small text-ink-3">{[room.courseTitle, room.termLabel, room.school].filter(Boolean).join(" · ")}</p>
        </div>
        <IconButton label="Close" size="sm" onClick={onClose}>
          <X className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="scroll-quiet pb-safe min-h-0 flex-1 overflow-y-auto">
        {room.access.canRead && (
          <Section title="Search">
            <SearchBox roomId={room.id} tz={tz} />
          </Section>
        )}
        {room.access.canRead && room.pinnedNotice && !room.access.isModerator && (
          <Section title="Pinned notice">
            <p className="whitespace-pre-wrap text-body text-ink [overflow-wrap:anywhere]">{room.pinnedNotice}</p>
          </Section>
        )}
        {room.access.isModerator && (
          <Section title="Pinned notice" aside={<Link href={`/admin/chats/${room.id}`} className="font-medium text-accent-text hover:underline">Moderation</Link>}>
            <PinnedEditor room={room} onSaved={onReload} />
          </Section>
        )}
        {room.me && (
          <Section title="Notifications">
            <Switch disabled={busy} checked={room.me.notificationsMuted} onChange={setMuted} label="Mute" />
          </Section>
        )}
        {room.access.canRead && (
          <Section title="Members" aside={!error && data ? members.length : undefined}>
            <ErrorText error={error} />
            {moderators.length > 0 && (
              <>
                <p className="text-meta font-medium text-ink-3">Moderators</p>
                <ul className="mb-2">{moderators.map(row)}</ul>
              </>
            )}
            <ul>{others.map(row)}</ul>
          </Section>
        )}
        <Section title="Rules">
          <ol className="list-decimal space-y-1 pl-5 text-small text-ink-2">
            {room.rules.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ol>
        </Section>
        <section className="flex flex-wrap gap-2 px-5 py-4">
          {room.access.canContact && (
            <Button variant="secondary" onClick={() => setContact(true)}>
              Contact moderators
            </Button>
          )}
          {room.me && room.access.canRead && (
            <Button variant="danger" disabled={busy} onClick={() => setLeaving(true)}>
              Leave chat
            </Button>
          )}
        </section>
      </div>
      <ContactDialog roomId={room.id} open={contact} onClose={() => setContact(false)} />
      <Dialog
        open={leaving}
        onClose={() => setLeaving(false)}
        size="sm"
        title={`Leave ${room.courseCode}?`}
        description={room.access.isModerator ? `You’ll lose your moderator role. ${rejoinNotice}` : rejoinNotice}
        footer={
          <>
            <Button variant="ghost" onClick={() => setLeaving(false)}>
              Stay
            </Button>
            <Button variant="danger" onClick={leave} loading={busy}>
              Leave
            </Button>
          </>
        }
      />
    </Sheet>
  );
}
