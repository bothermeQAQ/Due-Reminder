"use client";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { api, refreshAll, useApi } from "@/lib/api";
import { fmtDate, relative } from "@/lib/format";
import type { NotificationDTO } from "@/lib/types";
import { Button, Empty, LoadError, PageTitle, Skeleton, cn } from "@/components/ui";
import { useAppData } from "@/components/app/AppData";
import { useInspector } from "@/components/app/Inspector";

const KIND: Record<string, string> = {
  reminder: "Reminder",
  digest: "Daily digest",
  overdue: "Overdue",
  change: "Changed",
  new_task: "New",
  conflict: "Sources disagree",
  sync_error: "Sync problem",
  chat: "Class chat",
  test: "Test",
};

const CHANNEL: Record<string, string> = { in_app: "in the app", email: "email", push: "push" };

function delivery(n: NotificationDTO) {
  const ext = n.deliveries.filter((d) => d.channel !== "in_app");
  if (!ext.length) return null;
  return ext
    .map((d) => {
      if (d.status === "sent") return `${CHANNEL[d.channel]} sent`;
      if (d.status === "pending" || d.status === "sending") return `${CHANNEL[d.channel]} sending`;
      if (d.status === "skipped") return `${CHANNEL[d.channel]} not sent${d.lastError ? ` (${d.lastError.replace(/\.$/, "")})` : ""}`;
      return `${CHANNEL[d.channel]} failed${d.lastError ? `: ${d.lastError}` : ""}`;
    })
    .join(" · ");
}

export default function NotificationsPage() {
  const { tz } = useAppData();
  const inspector = useInspector();
  const router = useRouter();
  const { data, error, mutate } = useApi<{ items: NotificationDTO[]; unread: number }>("/api/notifications", { refreshInterval: 30_000 });
  const items = useMemo(() => data?.items ?? [], [data]);
  const read = async (id: string | "all") => {
    await api("/api/notifications/read", { method: "POST", json: { id } });
    mutate();
    refreshAll();
  };

  return (
    <div className="mx-auto max-w-[720px]">
      <PageTitle
        title="Notifications"
        actions={
          !!data?.unread && (
            <Button size="sm" variant="ghost" onClick={() => read("all")}>
              Mark all read
            </Button>
          )
        }
      />
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && items.length === 0 && <Empty>No notifications</Empty>}
      {items.length > 0 && (
        <ul className="border-t border-line">
          {items.map((n) => {
            const d = delivery(n);
            return (
              <li key={n.id} className="flex gap-3 border-b border-line py-3">
                <span aria-hidden className={cn("mt-[7px] h-2 w-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-exam")} />
                <div className="min-w-0 flex-1">
                  <p className="text-meta text-ink-3">
                    <span className={cn("font-medium", n.kind === "overdue" || n.kind === "sync_error" ? "text-danger" : n.kind === "change" || n.kind === "conflict" ? "text-warn" : "text-ink-2")}>{KIND[n.kind] ?? n.kind}</span> · <span className="tnum" title={fmtDate(n.createdAt, tz)}>{relative(n.createdAt)}</span>
                  </p>
                  <button
                    type="button"
                    className="mt-0.5 block text-left text-body font-medium text-ink hover:underline"
                    onClick={() => {
                      if (!n.readAt) read(n.id);
                      if (n.taskId) inspector.open(n.taskId);
                      else if (n.kind === "chat" && n.url?.startsWith("/chats/")) router.push(n.url);
                    }}
                  >
                    {n.title}
                  </button>
                  <p className="mt-0.5 whitespace-pre-line text-small text-ink-2">{n.body}</p>
                  {d && <p className="mt-1 text-meta text-ink-3">{d}</p>}
                </div>
                {!n.readAt && (
                  <Button size="sm" variant="ghost" onClick={() => read(n.id)} aria-label={`Mark “${n.title}” read`}>
                    Read
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
