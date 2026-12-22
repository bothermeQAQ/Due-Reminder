"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { ChevronLeft, Info, Pin } from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { untilLabel } from "@/lib/chat";
import { Button, Dialog, Empty, IconButton, LinkButton, Spinner, cn, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useChatRoom } from "@/components/chat/useChatRoom";
import { MessageList, type MessageActions } from "@/components/chat/MessageList";
import { Composer } from "@/components/chat/Composer";
import { RoomGate } from "@/components/chat/RoomGate";
import { RoomInfo } from "@/components/chat/RoomInfo";
import { ReportDialog } from "@/components/chat/ReportDialog";

/** The chat takes the whole window: the frame follows the visible area, so the keyboard never covers the box. */
function useChatFrame() {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.chat = "open";
    const vv = window.visualViewport;
    const set = () => {
      if (!vv) return;
      root.style.setProperty("--chat-vh", `${Math.round(vv.height)}px`);
      if (vv.offsetTop > 0) window.scrollTo(0, 0);
    };
    set();
    vv?.addEventListener("resize", set);
    return () => {
      vv?.removeEventListener("resize", set);
      delete root.dataset.chat;
      root.style.removeProperty("--chat-vh");
    };
  }, []);
}

export default function ChatRoomPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAppData();
  return <ChatRoom key={user.id + id} id={id} userId={user.id} />;
}

function ChatRoom({ id, userId }: { id: string; userId: string }) {
  const courseId = useSearchParams().get("course") ?? undefined;
  useChatFrame();
  const chat = useChatRoom(id, userId);
  return <RoomContent key={chat.room?.me?.id ?? "guest"} id={id} courseId={courseId} chat={chat} />;
}

function RoomContent({ id, courseId, chat }: { id: string; courseId?: string; chat: ReturnType<typeof useChatRoom> }) {
  const { tz, user } = useAppData();
  const toast = useToast();
  const { room, error } = chat;
  const [info, setInfo] = useState(false);
  const [replyId, setReplyId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  // A removed, held or blocked message must disappear from open dialogs and drafts too.
  const replyTo = chat.messages.find((m) => m.id === replyId && m.state === "visible") ?? null;
  const reporting = chat.messages.find((m) => m.id === reportId && m.state === "visible") ?? null;
  const removing = chat.messages.find((m) => m.id === removeId && (m.author?.self || room?.access.isModerator));

  useEffect(() => {
    if (!room?.courseCode) return;
    const prior = document.title;
    document.title = `${room.courseCode} · Class chats`;
    return () => { document.title = prior; };
  }, [room?.courseCode]);

  const actions: MessageActions = {
    reply: (m) => setReplyId(m.id),
    copy: (m) => {
      if (!navigator.clipboard) return toast.error("Couldn’t copy");
      void navigator.clipboard.writeText(m.body).then(() => toast("Copied"), () => toast.error("Couldn’t copy"));
    },
    report: (m) => setReportId(m.id),
    block: async (m) => {
      if (!m.author) return;
      try {
        await api(`/api/chats/${id}/members/${m.author.memberId}/block`, { method: "POST" });
        toast(`Blocked ${m.author.name}`);
        chat.reload();
      } catch (e) {
        toast.error(e);
      }
    },
    remove: (m) => setRemoveId(m.id),
    release: async (m) => {
      try {
        await api(`/api/admin/chats/held/${m.id}`, { method: "POST", json: { action: "release" } });
        toast("Released");
        chat.reload();
      } catch (e) {
        toast.error(e);
      }
    },
  };

  const confirmRemove = async () => {
    const m = removing;
    setRemoveId(null);
    if (!m) return;
    try {
      await chat.removeMessage(m.id);
      toast(m.author?.self ? "Deleted" : "Removed");
    } catch (e) {
      toast.error(e);
    }
  };

  if (error && !room) {
    const status = error instanceof ApiClientError ? error.status : 0;
    return (
      <div className="chat-frame flex flex-col">
        <Back />
        <Empty action={<>{![401, 403, 404].includes(status) && <Button onClick={chat.reload}>Try again</Button>}<LinkButton href="/chats">Class chats</LinkButton></>}>{status === 403 ? (error as Error).message : status === 404 ? "This chat isn’t available." : "Couldn’t load this chat."}</Empty>
      </div>
    );
  }
  if (!room)
    return (
      <div className="chat-frame flex items-center justify-center text-ink-3" aria-busy aria-label="Loading">
        <Spinner />
      </div>
    );

  const a = room.access;
  const sub = [room.termLabel, room.school, room.phase === "ended" || room.phase === "closed" ? "Read-only" : null].filter(Boolean).join(" · ");
  return (
    <div className={cn("chat-frame mx-auto flex max-w-[880px] flex-col", info && "xl:mr-[400px]")}>
      <header className="flex shrink-0 items-center gap-2 border-b border-line pb-2.5 pt-3 lg:pt-6">
        <Link href="/chats" className="-ml-2 inline-grid h-11 w-11 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-subtle hover:text-ink lg:hidden" aria-label="Class chats">
          <ChevronLeft className="h-5 w-5" />
        </Link>
        <button type="button" onClick={() => setInfo(true)} className="min-w-0 flex-1 rounded-control text-left">
          <h1 className="truncate text-section font-semibold text-ink lg:text-title lg:tracking-[-0.02em]">
            {room.courseCode}
            {room.courseTitle && <span className="ml-2 hidden font-normal text-ink-3 sm:inline lg:text-section">{room.courseTitle}</span>}
          </h1>
          <p className="line-clamp-2 text-small text-ink-3 [overflow-wrap:anywhere]">{sub}</p>
        </button>
        {chat.offline && <span className="text-meta text-warn">Offline</span>}
        <IconButton label="Chat details" onClick={() => setInfo((v) => !v)} className="pointer-coarse:h-11 pointer-coarse:w-11" aria-expanded={info}>
          <Info className="h-[18px] w-[18px]" />
        </IconButton>
      </header>

      {a.canRead && room.pinnedNotice && (
        <button type="button" onClick={() => setInfo(true)} className="flex shrink-0 items-start gap-2 border-b border-line py-2 text-left text-small text-ink-2">
          <Pin aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="line-clamp-2 whitespace-pre-line [overflow-wrap:anywhere]">{room.pinnedNotice}</span>
        </button>
      )}

      {a.canRead ? (
        <>
          <MessageList key={chat.view} chat={chat} tz={tz} actions={actions} />
          <div className="pb-safe shrink-0">
            {a.canPost ? (
              <Composer disabled={!chat.loaded} label={`Message ${room.courseCode}`} replyTo={replyTo} onCancelReply={() => setReplyId(null)} onSend={chat.send} />
            ) : (
              <p className="border-t border-line py-4 text-center text-small text-ink-3">{a.silencedUntil ? `A moderator paused your messages until ${untilLabel(a.silencedUntil, tz)}.` : "This chat is read-only."}</p>
            )}
          </div>
        </>
      ) : (
        <RoomGate key={room.access.state} room={room} tz={tz} onChange={chat.setRoom} defaultName={user.name} courseId={courseId} />
      )}

      <RoomInfo key={chat.view} room={room} tz={tz} open={info} onClose={() => setInfo(false)} onChange={chat.setRoom} onReload={chat.reload} />
      <ReportDialog key={reporting?.id ?? "closed"} roomId={room.id} message={reporting} onClose={() => setReportId(null)} onBlocked={chat.reload} />
      {removing && <RemoveDialog own={!!removing.author?.self} onCancel={() => setRemoveId(null)} onConfirm={confirmRemove} />}
    </div>
  );
}

function Back() {
  return (
    <div className="pt-3 lg:hidden">
      <Link href="/chats" className="-ml-2 inline-grid h-11 w-11 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-subtle hover:text-ink" aria-label="Class chats">
        <ChevronLeft className="h-5 w-5" />
      </Link>
    </div>
  );
}


function RemoveDialog({ own, onCancel, onConfirm }: { own: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open
      onClose={onCancel}
      size="sm"
      title={own ? "Delete message?" : "Remove message?"}
      description={own ? "It’s deleted for everyone." : "It’s removed for everyone."}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {own ? "Delete" : "Remove"}
          </Button>
        </>
      }
    />
  );
}
