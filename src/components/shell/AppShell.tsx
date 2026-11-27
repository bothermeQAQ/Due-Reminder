"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bell, CalendarDays, Inbox, LayoutDashboard, ListChecks, LogOut, Menu, Plug, Settings, X } from "lucide-react";
import { Suspense, useState, type ReactNode } from "react";
import { api, useApi } from "@/lib/api";
import { cn, ToastProvider } from "@/components/ui";
import { TaskDrawer } from "@/components/tasks/TaskDrawer";
import type { NotificationDTO } from "@/lib/types";

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/tasks", label: "All tasks", icon: ListChecks },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/review", label: "Import & review", icon: Inbox },
  { href: "/integrations", label: "Integrations", icon: Plug },
  { href: "/notifications", label: "Notifications", icon: Bell },
  { href: "/settings", label: "Settings", icon: Settings },
];

export interface ShellUser {
  email: string;
  name: string | null;
  isDemo: boolean;
  demoExpiresAt: string | null;
  timezone: string;
}

function Nav({ onNavigate, unread, reviewCount }: { onNavigate?: () => void; unread: number; reviewCount: number }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-0.5">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = path === href || path.startsWith(href + "/");
        const count = href === "/notifications" ? unread : href === "/review" ? reviewCount : 0;
        return (
          <Link key={href} href={href} onClick={onNavigate} className={cn("flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm", active ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100")}>
            <Icon className="h-4 w-4" />
            <span className="flex-1">{label}</span>
            {count > 0 && <span className={cn("rounded-full px-1.5 text-xs", active ? "bg-white/20" : "bg-blue-600 text-white")}>{count > 99 ? "99+" : count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

function DrawerHost({ timezone }: { timezone: string }) {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const id = sp.get("task");
  const close = () => {
    const next = new URLSearchParams(sp.toString());
    next.delete("task");
    router.replace(`${path}${next.toString() ? `?${next}` : ""}`, { scroll: false });
  };
  return id ? <TaskDrawer id={id} timezone={timezone} onClose={close} /> : null;
}

export function AppShell({ user, children }: { user: ShellUser; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { data: notif } = useApi<{ unread: number; items: NotificationDTO[] }>("/api/notifications", { refreshInterval: 60_000 });
  const { data: review } = useApi<Array<{ status: string; counts: { pending: number; accepted: number } }>>("/api/imports?status=pending_review", { refreshInterval: 120_000 });
  const reviewCount = (review ?? []).reduce((n, b) => n + b.counts.pending + b.counts.accepted, 0);
  const router = useRouter();
  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  };
  return (
    <ToastProvider>
      <div className="min-h-screen md:flex">
        <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white p-3 md:flex md:fixed md:inset-y-0">
          <Link href="/dashboard" className="mb-4 flex items-center gap-2 px-2 pt-1 text-base font-semibold text-slate-900">
            <span className="grid h-7 w-7 place-items-center rounded-md bg-blue-600 text-white">D</span> Due Reminder
          </Link>
          <Nav unread={notif?.unread ?? 0} reviewCount={reviewCount} />
          <div className="mt-auto border-t border-slate-100 pt-3 text-xs text-slate-500">
            <div className="truncate px-2" title={user.email}>{user.isDemo ? "Demo student" : user.email}</div>
            <div className="px-2">{user.timezone}</div>
            <button onClick={logout} className="mt-2 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-slate-600 hover:bg-slate-100">
              <LogOut className="h-4 w-4" /> Sign out
            </button>
          </div>
        </aside>
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5 md:hidden">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold">
            <span className="grid h-7 w-7 place-items-center rounded-md bg-blue-600 text-white">D</span> Due Reminder
          </Link>
          <div className="flex items-center gap-1">
            <Link href="/notifications" className="relative rounded p-2 text-slate-700" aria-label="Notifications">
              <Bell className="h-5 w-5" />
              {(notif?.unread ?? 0) > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-blue-600" />}
            </Link>
            <button onClick={() => setOpen(true)} className="rounded p-2 text-slate-700" aria-label="Menu">
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </header>
        {open && (
          <div className="fixed inset-0 z-40 bg-slate-900/40 md:hidden" onClick={() => setOpen(false)}>
            <div className="h-full w-72 bg-white p-3" onClick={(e) => e.stopPropagation()}>
              <div className="mb-3 flex items-center justify-between">
                <span className="font-semibold">Menu</span>
                <button onClick={() => setOpen(false)} className="rounded p-1" aria-label="Close menu">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <Nav onNavigate={() => setOpen(false)} unread={notif?.unread ?? 0} reviewCount={reviewCount} />
              <button onClick={logout} className="mt-4 flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-slate-600 hover:bg-slate-100">
                <LogOut className="h-4 w-4" /> Sign out
              </button>
            </div>
          </div>
        )}
        <main className="min-w-0 flex-1 md:ml-60">
          {user.isDemo && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
              <strong>Demo mode</strong> — sample courses and data parsed by the real engine. Nothing here touches real accounts; the sandbox is deleted{" "}
              {user.demoExpiresAt ? `after ${new Date(user.demoExpiresAt).toLocaleString()}` : "periodically"}.{" "}
              <Link href="/signup" className="font-medium underline">
                Create a real account
              </Link>
            </div>
          )}
          <div className="mx-auto max-w-6xl p-4 md:p-6">{children}</div>
        </main>
      </div>
      <Suspense>
        <DrawerHost timezone={user.timezone} />
      </Suspense>
    </ToastProvider>
  );
}
