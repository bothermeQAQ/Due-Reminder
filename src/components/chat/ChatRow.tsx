import Link from "next/link";
import { BellOff } from "lucide-react";
import type { ChatListItemDTO } from "@/lib/chat-types";
import { listStatus } from "@/lib/chat";
import { cn } from "@/components/ui";

export function ChatRow({ item, onClick, showSchool, courseId }: { item: ChatListItemDTO; onClick?: () => void; showSchool?: boolean; courseId?: string }) {
  const status = listStatus(item);
  const course = courseId && item.state !== "member" ? `?course=${encodeURIComponent(courseId)}` : "";
  return (
    <li>
      <Link href={`/chats/${item.id}${course}`} onClick={onClick} className="-mx-2 flex items-center gap-3 rounded-control px-2 py-2.5 hover:bg-subtle pointer-coarse:py-3">
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-baseline gap-2">
            <span className={cn("max-w-full shrink-0 text-body-lg text-ink [overflow-wrap:anywhere]", item.unread > 0 && !item.muted ? "font-semibold" : "font-medium")}>{item.courseCode}</span>
            {item.courseTitle && <span className="truncate text-small text-ink-3">{item.courseTitle}</span>}
          </p>
          <p className="text-meta text-ink-3 [overflow-wrap:anywhere]">{showSchool ? `${item.termLabel} · ${item.school}` : item.termLabel}</p>
        </div>
        {status && <span className={cn("shrink-0 text-meta", item.state === "rejected" || item.state === "removed" ? "text-danger" : item.state === "pending" ? "text-ink-2" : "text-warn")}>{status}</span>}
        {item.muted && <BellOff className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-label="Muted" />}
        {item.unread > 0 && (
          <span className={cn("min-w-[22px] shrink-0 rounded-full px-1.5 text-center text-meta font-semibold tnum", item.muted ? "bg-subtle text-ink-3" : "bg-accent-soft text-accent-text")} aria-label={`${item.unread} unread`}>
            {item.unread > 99 ? "99+" : item.unread}
          </span>
        )}
      </Link>
    </li>
  );
}
