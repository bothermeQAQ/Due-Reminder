"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import type { ChatRoomDTO } from "@/lib/chat-types";
import { untilLabel } from "@/lib/chat";
import { Button, LinkButton, StatusLine, useToast } from "@/components/ui";
import { RequestDialog } from "./RequestDialog";
import { ContactDialog } from "./ContactDialog";

/** Everything a student sees in a chat they can't read yet: request, waiting, declined, removed… */
export function RoomGate({ room, tz, onChange, defaultName, courseId }: { room: ChatRoomDTO; tz: string; onChange: (r: ChatRoomDTO) => void; defaultName?: string | null; courseId?: string }) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [contact, setContact] = useState(false);
  const [busy, setBusy] = useState(false);
  const a = room.access;
  const req = a.request;

  const act = async (path: string, method: "POST" | "DELETE", done?: string) => {
    setBusy(true);
    try {
      const r = await api<ChatRoomDTO>(`/api/chats/${room.id}/${path}`, { method });
      onChange(r);
      if (done) toast(done);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const ask = a.canRequest && (
    <Button variant="primary" onClick={() => setAsking(true)}>
      {a.state === "none" ? "Request to join" : a.state === "reverify" || a.state === "email_changed" ? "Confirm enrollment" : "Request again"}
    </Button>
  );
  const contactButton = a.canContact && !a.canRequest && (
    <Button variant="ghost" onClick={() => setContact(true)}>
      Contact moderators
    </Button>
  );
  const later = !a.canRequest && a.declines < 3 && room.phase === "open" && a.reapplyAt && new Date(a.reapplyAt) > new Date() && <p className="text-small text-ink-3">You can ask again after {untilLabel(a.reapplyAt, tz)}.</p>;

  let body: React.ReactNode;
  switch (a.state) {
    case "pending":
      body = (
        <>
          <StatusLine tone="info">Waiting for approval</StatusLine>
          {req && (
            <p className="text-body text-ink-2">
              Reference <span className="select-all font-semibold tracking-wide text-ink">{req.reference}</span>
            </p>
          )}
          {room.verificationNote && <p className="max-w-md whitespace-pre-line text-body text-ink-2">{room.verificationNote}</p>}
          <div className="flex flex-wrap justify-center gap-2">
            {contactButton}
            <Button variant="ghost" loading={busy} onClick={() => act("request", "DELETE", "Request cancelled")}>
              Cancel request
            </Button>
          </div>
        </>
      );
      break;
    case "rejected":
      body = (
        <>
          <StatusLine tone="error">Request declined</StatusLine>
          {req?.reason && <p className="max-w-md text-body text-ink">{req.reason}</p>}
          {req?.note && <p className="max-w-md whitespace-pre-line text-body text-ink-2">{req.note}</p>}
          {later}
          <div className="flex flex-wrap justify-center gap-2">
            {ask}
            {contactButton}
          </div>
        </>
      );
      break;
    case "removed":
      body = (
        <>
          <StatusLine tone="error">Removed from this chat</StatusLine>
          {later}
          <div className="flex flex-wrap justify-center gap-2">
            {ask}
            {contactButton}
          </div>
        </>
      );
      break;
    case "left":
      body = (
        <>
          <StatusLine tone="off">You left this chat</StatusLine>
          {later}
          <div className="flex flex-wrap justify-center gap-2">
            {a.canRejoin && (
              <Button variant="primary" loading={busy} onClick={() => act("rejoin", "POST", "Rejoined")}>
                Rejoin
              </Button>
            )}
            {ask}
            {!a.canRejoin && contactButton}
          </div>
        </>
      );
      break;
    case "reverify":
    case "email_changed":
      body = (
        <>
          <StatusLine tone="warn">{a.state === "email_changed" ? "Your email changed" : "Confirm your enrollment"}</StatusLine>
          {room.phase !== "open" && <p className="text-body text-ink-2">This chat is closed.</p>}
          {later}
          <div className="flex flex-wrap justify-center gap-2">{ask}{contactButton}</div>
        </>
      );
      break;
    case "verify_email":
      body = (
        <>
          <StatusLine tone="warn">Verify your school email to join</StatusLine>
          <LinkButton href="/settings#sign-in" variant="primary">
            Verify email
          </LinkButton>
        </>
      );
      break;
    case "ineligible":
      body = (
        <>
          <StatusLine tone="off">Only for students at {room.school}</StatusLine>
          <div className="flex flex-wrap justify-center gap-2">{contactButton}</div>
        </>
      );
      break;
    case "banned_room":
      body = (
        <>
          <StatusLine tone="error">You can’t join this chat</StatusLine>
          <LinkButton href="/support#class-chats" variant="ghost">
            Appeal
          </LinkButton>
        </>
      );
      break;
    case "banned":
      body = (
        <>
          <StatusLine tone="error">Your account can’t use class chats</StatusLine>
          <LinkButton href="/support#class-chats" variant="ghost">
            Appeal
          </LinkButton>
        </>
      );
      break;
    case "archived":
      body = <StatusLine tone="off">This chat was archived</StatusLine>;
      break;
    default:
      body = (
        <>
          {room.phase !== "open" && <StatusLine tone="off">This chat is closed</StatusLine>}
          {later}
          <div className="flex flex-wrap justify-center gap-2">{ask}{contactButton}</div>
        </>
      );
  }

  return (
    <div className="scroll-quiet flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-y-auto py-8 text-center [overflow-wrap:anywhere]">
      {body}
      {asking && a.canRequest && <RequestDialog key={room.rulesVersion} room={room} open={asking} onClose={() => setAsking(false)} onDone={onChange} defaultName={defaultName} courseId={courseId} />}
      <ContactDialog roomId={room.id} open={contact && a.canContact} onClose={() => setContact(false)} />
    </div>
  );
}
