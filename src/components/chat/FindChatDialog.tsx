"use client";
import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { useApi } from "@/lib/api";
import type { ChatDirectoryDTO } from "@/lib/chat-types";
import { Dialog, ErrorText, Input, LinkButton, Spinner } from "@/components/ui";
import { ChatRow } from "./ChatRow";

/** Open chats at the student's school, searchable by course code or title. */
export function FindChatDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error, isLoading } = useApi<ChatDirectoryDTO>(open ? `/api/chats/directory?q=${encodeURIComponent(query)}` : null, { keepPreviousData: true });
  return (
    <Dialog open={open} onClose={onClose} title="Find a class chat">
      <div className="relative mb-2">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search courses" placeholder="Course code or title" className="pl-8" data-autofocus maxLength={80} />
      </div>
      <ErrorText error={error} />
      {isLoading && !data && (
        <div className="flex justify-center py-6 text-ink-3">
          <Spinner />
        </div>
      )}
      {data && (
        <ul className="min-h-[120px]">
          {data.rooms.map((r) => (
            <ChatRow key={r.id} item={r} onClick={onClose} />
          ))}
          {data.rooms.length === 0 && (
            <li className="space-y-3 py-8 text-center text-body text-ink-3">
              <p>No results</p>
              <LinkButton href="/support#class-chats">Request a chat</LinkButton>
            </li>
          )}
        </ul>
      )}
    </Dialog>
  );
}
