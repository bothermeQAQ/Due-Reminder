"use client";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import type { ChatBlockDTO, ChatHomeDTO } from "@/lib/chat-types";
import { MoreHorizontal } from "lucide-react";
import { Button, Dialog, Empty, IconButton, LinkButton, Menu, LoadError, PageTitle, SectionHeading, Skeleton, useToast } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { ChatRow } from "@/components/chat/ChatRow";
import { FindChatDialog } from "@/components/chat/FindChatDialog";

function BlockedDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const { data, mutate } = useApi<{ blocks: ChatBlockDTO[] }>(open ? "/api/chats/blocks" : null);
  const unblock = async (b: ChatBlockDTO) => {
    try {
      await api(`/api/chats/blocks/${b.id}`, { method: "DELETE" });
      toast(`Unblocked ${b.name}`);
      await mutate();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Blocked" size="sm">
      {!data && <Skeleton rows={2} />}
      {data && data.blocks.length === 0 && <p className="py-6 text-center text-body text-ink-3">No one</p>}
      <ul className="divide-y divide-line">
        {data?.blocks.map((b) => (
          <li key={b.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-body text-ink">{b.name}</p>
              {b.room && <p className="truncate text-meta text-ink-3">{b.room}</p>}
            </div>
            <Button size="sm" onClick={() => unblock(b)}>
              Unblock
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export default function ChatsPage() {
  const { user } = useAppData();
  const { data, error, mutate } = useApi<ChatHomeDTO>("/api/chats", { refreshInterval: 30_000 });
  const [finding, setFinding] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const domain = user.email.split("@")[1] ?? "";
  const canFind = !!data && !data.ineligible;
  const isPast = (r: ChatHomeDTO["rooms"][number]) => r.state === "member" && r.phase !== "open";
  const showSchool = new Set([...(data?.schools ?? []), ...(data?.rooms.map((r) => r.school) ?? [])]).size > 1;
  const current = data?.rooms.filter((r) => !isPast(r)) ?? [];
  const past = data?.rooms.filter(isPast) ?? [];

  let empty: React.ReactNode = null;
  if (data?.ineligible === "demo") empty = <Empty>Class chats aren’t available in the sample workspace.</Empty>;
  else if (data?.ineligible === "verify_email")
    empty = (
      <Empty action={<LinkButton href="/settings#sign-in" variant="primary">Verify email</LinkButton>}>Verify your school email to join class chats.</Empty>
    );
  else if (data?.ineligible === "banned") empty = <Empty action={<LinkButton href="/support#class-chats">Appeal</LinkButton>}>Your account can’t use class chats.</Empty>;
  else if (data?.ineligible === "no_school" && !data.rooms.length)
    empty = <Empty action={<><LinkButton href="/support#class-chats" variant="primary">Request a chat</LinkButton><LinkButton href="/settings#sign-in">Change email</LinkButton></>}>No class chats for {domain} yet.</Empty>;
  else if (data && !data.rooms.length)
    empty = (
      <Empty
        action={
          <Button variant="primary" onClick={() => setFinding(true)}>
            Find a chat
          </Button>
        }
      >
        No class chats yet
      </Empty>
    );

  return (
    <div className="mx-auto max-w-[720px]">
      <PageTitle
        title="Class chats"
        sub={data?.schools.length && !showSchool ? data.schools[0] : undefined}
        actions={
          canFind && (
            <>
              {!!data?.rooms.length && <Button onClick={() => setFinding(true)}>Find a chat</Button>}
              <Menu
                label="More"
                items={[{ label: "Blocked", onSelect: () => setBlocked(true) }]}
                trigger={(p) => (
                  <IconButton label="More" {...p}>
                    <MoreHorizontal className="h-4 w-4" />
                  </IconButton>
                )}
              />
            </>
          )
        }
      />
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={4} />}
      {empty}
      {current.length > 0 && (
        <ul>
          {current.map((r) => (
            <ChatRow key={r.id} item={r} showSchool={showSchool} />
          ))}
        </ul>
      )}
      {past.length > 0 && (
        <>
          <SectionHeading>Past terms</SectionHeading>
          <ul>
            {past.map((r) => (
              <ChatRow key={r.id} item={r} showSchool={showSchool} />
            ))}
          </ul>
        </>
      )}
      <FindChatDialog open={finding} onClose={() => setFinding(false)} />
      <BlockedDialog open={blocked} onClose={() => setBlocked(false)} />
    </div>
  );
}
