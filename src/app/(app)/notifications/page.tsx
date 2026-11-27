"use client";
import Link from "next/link";
import { api, refreshAll, useApi } from "@/lib/api";
import { fmtDate, relative } from "@/lib/format";
import type { NotificationDTO } from "@/lib/types";
import { Badge, Button, Card, cn, Empty, Spinner, useToast } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";

const KIND: Record<string, { label: string; color: string }> = {
  reminder: { label: "Reminder", color: "blue" },
  overdue: { label: "Overdue", color: "red" },
  change: { label: "Deadline change", color: "purple" },
  new_task: { label: "New task", color: "green" },
  conflict: { label: "Needs review", color: "yellow" },
  digest: { label: "Daily digest", color: "gray" },
  sync_error: { label: "Sync problem", color: "red" },
  test: { label: "Test", color: "gray" },
};

export default function NotificationsPage() {
  const tz = useTz();
  const toast = useToast();
  const { data, mutate } = useApi<{ unread: number; items: NotificationDTO[] }>("/api/notifications");
  const read = async (id: string) => {
    await api("/api/notifications/read", { method: "POST", json: { id } });
    mutate();
    refreshAll();
  };
  const test = async (channel: "in_app" | "email" | "push") => {
    try {
      const r = await api<{ status: string; error: string | null } | null>("/api/notifications/test", { method: "POST", json: { channel } });
      toast(r?.status === "sent" ? "ok" : "error", r?.status === "sent" ? `Test ${channel.replace("_", "-")} notification delivered.` : `Not delivered: ${r?.error ?? r?.status}`);
      mutate();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };
  return (
    <>
      <PageHeader
        title="Notifications"
        description="Reminders, overdue alerts, deadline changes and digests. Delivery runs on the server, so it works with this page closed."
        actions={
          <>
            <Button size="sm" onClick={() => test("in_app")}>Test in-app</Button>
            <Button size="sm" onClick={() => test("email")}>Test email</Button>
            <Button size="sm" onClick={() => test("push")}>Test push</Button>
            <Button size="sm" variant="ghost" onClick={() => read("all")} disabled={!data?.unread}>Mark all read</Button>
          </>
        }
      />
      <Card>
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <Empty>No notifications yet. Reminders appear here as deadlines approach.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.items.map((n) => {
              const k = KIND[n.kind] ?? { label: n.kind, color: "gray" };
              return (
                <li key={n.id} className={cn("flex gap-3 py-3", !n.readAt && "bg-blue-50/40")}>
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-blue-600")} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge color={k.color}>{k.label}</Badge>
                      {n.url ? (
                        <Link href={n.url} onClick={() => !n.readAt && read(n.id)} className="text-sm font-medium hover:underline">
                          {n.title}
                        </Link>
                      ) : (
                        <span className="text-sm font-medium">{n.title}</span>
                      )}
                    </div>
                    <p className="mt-0.5 whitespace-pre-line text-sm text-slate-700">{n.body}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {relative(n.createdAt)} · {fmtDate(n.createdAt, tz)}
                      {n.deliveries
                        .filter((d) => d.channel !== "in_app")
                        .map((d) => (
                          <span key={d.channel} title={d.lastError ?? undefined}>
                            {" "}· {d.channel}: {d.status}
                            {d.lastError ? ` (${d.lastError})` : ""}
                          </span>
                        ))}
                    </p>
                  </div>
                  {!n.readAt && (
                    <Button size="sm" variant="ghost" onClick={() => read(n.id)}>
                      Mark read
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
