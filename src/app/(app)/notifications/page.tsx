"use client";
import Link from "next/link";
import { AlarmClock, Bell, GitCompare, History, Newspaper, PlugZap, Sparkles, TriangleAlert, type LucideIcon } from "lucide-react";
import { api, refreshAll, useApi } from "@/lib/api";
import { fmtDate, relative } from "@/lib/format";
import type { NotificationDTO } from "@/lib/types";
import { Badge, Button, Card, cn, Empty, Spinner, useToast } from "@/components/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { useTz } from "@/components/shell/useTz";

const KIND: Record<string, { label: string; color: string; icon: LucideIcon; tone: string }> = {
  reminder: { label: "Reminder", color: "blue", icon: AlarmClock, tone: "bg-brand-50 text-brand-600" },
  overdue: { label: "Overdue", color: "red", icon: TriangleAlert, tone: "bg-red-50 text-red-600" },
  change: { label: "Deadline change", color: "purple", icon: History, tone: "bg-violet-50 text-violet-600" },
  new_task: { label: "New task", color: "green", icon: Sparkles, tone: "bg-emerald-50 text-emerald-600" },
  conflict: { label: "Needs review", color: "yellow", icon: GitCompare, tone: "bg-amber-50 text-amber-600" },
  digest: { label: "Daily digest", color: "gray", icon: Newspaper, tone: "bg-slate-100 text-slate-600" },
  sync_error: { label: "Sync problem", color: "red", icon: PlugZap, tone: "bg-red-50 text-red-600" },
  test: { label: "Test", color: "gray", icon: Bell, tone: "bg-slate-100 text-slate-600" },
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
              const k = KIND[n.kind] ?? KIND.test;
              return (
                <li key={n.id} className={cn("-mx-2 flex gap-3 rounded-lg px-2 py-3", !n.readAt && "bg-brand-50/40")}>
                  <span className={cn("relative grid h-9 w-9 shrink-0 place-items-center rounded-full", k.tone)}>
                    <k.icon className="h-4 w-4" />
                    {!n.readAt && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-brand-600 ring-2 ring-white" />}
                  </span>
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
