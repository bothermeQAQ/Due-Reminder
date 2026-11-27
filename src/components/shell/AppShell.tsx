"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bell, CalendarDays, Home, Inbox, ListChecks, LogOut, MoreHorizontal, Plug, Plus, Settings, X, type LucideIcon } from "lucide-react";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { api, useApi } from "@/lib/api";
import { Button, cn, Kbd, Logo, Modal, ToastProvider } from "@/components/ui";
import { TaskDrawer } from "@/components/tasks/TaskDrawer";
import { TaskForm } from "@/components/tasks/TaskForm";
import type { NotificationDTO } from "@/lib/types";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}
const GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "Plan",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: Home },
      { href: "/tasks", label: "All tasks", icon: ListChecks },
      { href: "/calendar", label: "Calendar", icon: CalendarDays },
    ],
  },
  {
    title: "Sources",
    items: [
      { href: "/review", label: "Import & review", icon: Inbox },
      { href: "/integrations", label: "Integrations", icon: Plug },
    ],
  },
  {
    title: "You",
    items: [
      { href: "/notifications", label: "Notifications", icon: Bell },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

export interface ShellUser {
  email: string;
  name: string | null;
  isDemo: boolean;
  demoExpiresAt: string | null;
  timezone: string;
}

function useCounts() {
  const { data: notif } = useApi<{ unread: number; items: NotificationDTO[] }>("/api/notifications", { refreshInterval: 60_000 });
  const { data: review } = useApi<Array<{ status: string; counts: { pending: number; accepted: number } }>>("/api/imports?status=pending_review", { refreshInterval: 120_000 });
  return { unread: notif?.unread ?? 0, review: (review ?? []).reduce((n, b) => n + b.counts.pending + b.counts.accepted, 0) };
}

function isActive(path: string, href: string) {
  return path === href || path.startsWith(href + "/");
}

function SidebarNav({ counts }: { counts: { unread: number; review: number } }) {
  const path = usePathname();
  return (
    <nav className="space-y-5">
      {GROUPS.map((g) => (
        <div key={g.title}>
          <p className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g.title}</p>
          <div className="space-y-0.5">
            {g.items.map(({ href, label, icon: Icon }) => {
              const active = isActive(path, href);
              const count = href === "/notifications" ? counts.unread : href === "/review" ? counts.review : 0;
              return (
                <Link key={href} href={href} className={cn("group flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[14px] font-medium transition-colors", active ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900")}>
                  <Icon className={cn("h-[18px] w-[18px]", active ? "text-brand-600" : "text-slate-400 group-hover:text-slate-600")} />
                  <span className="flex-1">{label}</span>
                  {count > 0 && <span className={cn("min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold", active ? "bg-brand-600 text-white" : "bg-slate-200 text-slate-700")}>{count > 99 ? "99+" : count}</span>}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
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

function initials(user: ShellUser) {
  const src = user.isDemo ? "Demo" : user.name || user.email;
  return src
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]!.toUpperCase())
    .join("");
}

export function AppShell({ user, children }: { user: ShellUser; children: ReactNode }) {
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState(false);
  const counts = useCounts();
  const router = useRouter();
  const path = usePathname();
  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (e.key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setAdding(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const mobileTabs: NavItem[] = [
    { href: "/dashboard", label: "Home", icon: Home },
    { href: "/tasks", label: "Tasks", icon: ListChecks },
    { href: "/calendar", label: "Calendar", icon: CalendarDays },
    { href: "/review", label: "Import", icon: Inbox },
  ];
  return (
    <ToastProvider>
      <div className="min-h-screen md:flex">
        {/* Desktop sidebar */}
        <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200/80 bg-white px-3 py-4 md:fixed md:inset-y-0 md:flex">
          <Link href="/dashboard" className="mb-5 px-2.5">
            <Logo />
          </Link>
          <Button variant="primary" className="mb-5 w-full justify-between" onClick={() => setAdding(true)}>
            <span className="inline-flex items-center gap-1.5">
              <Plus className="h-4 w-4" /> New task
            </span>
            <span className="rounded bg-white/20 px-1.5 text-[11px]">N</span>
          </Button>
          <SidebarNav counts={counts} />
          <div className="mt-auto rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-200/70">
            <div className="flex items-center gap-2.5">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-100 text-[12px] font-semibold text-brand-700">{initials(user)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-slate-800">{user.isDemo ? "Demo student" : user.name || user.email.split("@")[0]}</p>
                <p className="truncate text-[11px] text-slate-500">{user.isDemo ? "Sample data" : user.email}</p>
              </div>
              <button onClick={logout} className="rounded-md p-1.5 text-slate-400 hover:bg-white hover:text-slate-700" aria-label="Sign out" title="Sign out">
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </aside>

        {/* Mobile top bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-200/80 bg-white/90 px-4 py-2.5 backdrop-blur md:hidden">
          <Link href="/dashboard">
            <Logo size={26} />
          </Link>
          <div className="flex items-center gap-1">
            <Link href="/notifications" className="relative rounded-lg p-2 text-slate-600" aria-label="Notifications">
              <Bell className="h-5 w-5" />
              {counts.unread > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-brand-600 ring-2 ring-white" />}
            </Link>
            <button onClick={() => setAdding(true)} className="rounded-lg bg-brand-600 p-2 text-white" aria-label="New task">
              <Plus className="h-5 w-5" />
            </button>
          </div>
        </header>

        <main className="min-w-0 flex-1 pb-20 md:ml-64 md:pb-0">
          {user.isDemo && (
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-b border-amber-200/70 bg-amber-50 px-4 py-2 text-center text-[13px] text-amber-900">
              <span className="rounded bg-amber-200/70 px-1.5 text-[11px] font-semibold uppercase tracking-wide">Demo</span>
              <span className="hidden sm:inline">Fictional sample courses, parsed by the real engine. Nothing touches real accounts.</span>
              <span className="sm:hidden">Sample data only.</span>
              <Link href="/signup" className="font-semibold underline underline-offset-2">
                <span className="hidden sm:inline">Create a real account →</span>
                <span className="sm:hidden">Sign up →</span>
              </Link>
            </div>
          )}
          <div className="dr-fade-in mx-auto max-w-6xl px-4 py-5 md:px-8 md:py-8">{children}</div>
        </main>

        {/* Mobile bottom tabs */}
        <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
          {mobileTabs.map(({ href, label, icon: Icon }) => {
            const active = isActive(path, href);
            return (
              <Link key={href} href={href} className={cn("relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium", active ? "text-brand-700" : "text-slate-500")}>
                <Icon className="h-5 w-5" />
                {label}
                {href === "/review" && counts.review > 0 && <span className="absolute right-[22%] top-1.5 h-2 w-2 rounded-full bg-brand-600" />}
              </Link>
            );
          })}
          <button onClick={() => setMore(true)} className="flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-slate-500">
            <MoreHorizontal className="h-5 w-5" /> More
          </button>
        </nav>
        {more && (
          <div className="fixed inset-0 z-40 bg-slate-900/40 md:hidden" onClick={() => setMore(false)}>
            <div className="dr-fade-in absolute inset-x-0 bottom-0 rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-semibold">More</span>
                <button onClick={() => setMore(false)} className="rounded p-1" aria-label="Close menu">
                  <X className="h-5 w-5" />
                </button>
              </div>
              {[
                { href: "/integrations", label: "Integrations", icon: Plug },
                { href: "/notifications", label: `Notifications${counts.unread ? ` (${counts.unread})` : ""}`, icon: Bell },
                { href: "/settings", label: "Settings", icon: Settings },
              ].map(({ href, label, icon: Icon }) => (
                <Link key={href} href={href} onClick={() => setMore(false)} className="flex items-center gap-3 rounded-lg px-2 py-3 text-[15px] text-slate-800 hover:bg-slate-50">
                  <Icon className="h-5 w-5 text-slate-400" /> {label}
                </Link>
              ))}
              <button onClick={logout} className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-[15px] text-slate-800 hover:bg-slate-50">
                <LogOut className="h-5 w-5 text-slate-400" /> Sign out
              </button>
            </div>
          </div>
        )}
      </div>
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title={
          <span className="flex items-center gap-2">
            New task <Kbd>N</Kbd>
          </span>
        }
      >
        <TaskForm tz={user.timezone} onDone={() => setAdding(false)} />
      </Modal>
      <Suspense>
        <DrawerHost timezone={user.timezone} />
      </Suspense>
    </ToastProvider>
  );
}
