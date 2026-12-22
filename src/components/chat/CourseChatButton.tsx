"use client";
import { MessagesSquare } from "lucide-react";
import { useState } from "react";
import { useApi } from "@/lib/api";
import type { CourseChatDTO } from "@/lib/chat-types";
import { Button, Dialog, LinkButton } from "@/components/ui";
import { ChatRow } from "./ChatRow";

/** "Class chat" on a course page, only when a chat exists for this course and term. */
export function CourseChatButton({ courseId }: { courseId: string }) {
  const [choosing, setChoosing] = useState(false);
  const { data, error } = useApi<CourseChatDTO>(`/api/chats/course/${courseId}`);
  if (!data || error || data.ineligible === "banned") return null;
  const rooms = data.room ? [data.room, ...data.others] : data.others;
  if (!rooms.length) return null;
  const unread = rooms.reduce((n, item) => n + (item.muted ? 0 : item.unread), 0);
  const label = unread ? `Class chat, ${unread} unread` : undefined;
  const content = (
    <>
      <MessagesSquare className="h-4 w-4 text-ink-3" aria-hidden />
      Class chat
      {unread > 0 && <span className="text-meta font-semibold text-accent-text tnum">{unread}</span>}
    </>
  );
  if (rooms.length === 1) {
    const room = rooms[0];
    const href = room.state === "member" ? `/chats/${room.id}` : `/chats/${room.id}?course=${encodeURIComponent(courseId)}`;
    return <LinkButton href={href} aria-label={label}>{content}</LinkButton>;
  }
  return (
    <>
      <Button aria-label={label} onClick={() => setChoosing(true)}>{content}</Button>
      <Dialog open={choosing} title="Class chats" onClose={() => setChoosing(false)}>
        <ul>
          {rooms.map((item) => (
            <ChatRow key={item.id} item={item} courseId={courseId} showSchool onClick={() => setChoosing(false)} />
          ))}
        </ul>
      </Dialog>
    </>
  );
}
