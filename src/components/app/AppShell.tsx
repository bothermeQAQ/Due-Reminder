"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, Inbox, Menu as MenuIcon, MessagesSquare, Plus, Search, Settings, ShieldCheck, Waypoints, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { forgetUnsent } from "@/lib/chat-unsent";
import { signOutBrowser } from "@/lib/use-push";
import type { AppUserDTO } from "@/lib/types";
import { CourseDot, Dialog, IconButton, Kbd, Logo, LogoMark, ToastProvider, cn, useFocusTrap, useToast } from "@/components/ui";
import { AgendaIcon, type AgendaDestination } from "@/components/ui/AgendaIcon";
import { AppDataProvider, useAppData } from "./AppData";
import { CommandPalette } from "./CommandPalette";
import { InspectorProvider } from "./Inspector";
import { QuickAdd } from "./QuickAdd";
import { TourProvider } from "./Tour";

interface NavItem {
  href: string;
  label: string;
  icon?: LucideIcon;
  destination?: AgendaDestination;
  count?: number;
  tone?: "danger";
  /** What the first-run tour calls it (Tour.tsx). */
  tour?: string;
}

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

const SHORTCUTS: Array<[string, string]> = [
  ["⌘ K", "Search and commands"],
  ["N", "Add a task"],
  ["J / K", "Move down / up"],
  ["↵", "Open the task"],
  ["X", "Mark done / not done"],
  ["E", "Change the date"],
  ["⌫", "Delete (with undo)"],
  ["S", "Select; Shift+J/K extends"],
  ["Esc", "Close / clear selection"],
  ["G T · G U · G C · G A", "Go to Today, Upcoming, Calendar, All tasks"],
  ["?", "This list"],
];

function NavLink({ item, active, onClick }: { item: NavItem; active: boolean; onClick?: () => void }) {
  const Icon = item.icon;
  return (
    <Link
      data-destination={item.destination}
      data-tour={item.tour}
      href={item.href}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn("flex h-9 items-center gap-2.5 rounded-control px-2.5 text-body transition-colors", active ? "bg-surface font-semibold text-ink shadow-sm" : "text-ink-2 hover:bg-subtle hover:text-ink")}
    >
      {item.destination ? <AgendaIcon destination={item.destination} className="nav-glyph" /> : Icon && <Icon className="size-[18px] shrink-0 text-ink-3" aria-hidden strokeWidth={1.7} />}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {!!item.count && <span className={cn("text-meta tnum", item.tone === "danger" ? "font-medium text-danger" : "text-ink-3")}>{item.count}</span>}
    </Link>
  );
}

function Sidebar({ onSearch, onAdd, onNavigate }: { onSearch: () => void; onAdd: () => void; onNavigate?: () => void }) {
  const pathname = usePathname();
  const toast = useToast();
  const { summary, activeCourses, user } = useAppData();
  const main: NavItem[] = [
    { href: "/today", label: "Today", destination: "today", count: (summary?.today ?? 0) + (summary?.overdue ?? 0), tone: summary?.overdue ? "danger" : undefined },
    { href: "/upcoming", label: "Upcoming", destination: "upcoming" },
    { href: "/calendar", label: "Calendar", destination: "calendar" },
    { href: "/tasks", label: "All tasks", destination: "tasks" },
  ];
  const lower: NavItem[] = [
    { href: "/review", label: "Review", icon: Inbox, tour: "review", count: (summary?.review ?? 0) + (summary?.conflicts ?? 0) },
    { href: "/sources", label: "Sources", icon: Waypoints, tour: "sources", count: summary?.sourceProblems.length, tone: "danger" },
    { href: "/notifications", label: "Notifications", icon: Bell, count: summary?.unread },
    ...(user.isDemo ? [] : [{ href: "/chats", label: "Class chats", icon: MessagesSquare, tour: "chats", count: summary?.chatUnread }]),
    ...(summary?.staffQueue != null ? [{ href: "/admin", label: "Moderation", icon: ShieldCheck, count: summary.staffQueue }] : []),
    { href: "/settings", label: "Settings", icon: Settings },
  ];
  const at = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label="Main" className="flex h-full flex-col gap-5 px-4 pb-4 pt-6">
      <Link href="/today" onClick={onNavigate} className="flex h-8 items-center px-2" aria-label="Due Reminder — Today">
        <Logo />
      </Link>
      <div className="flex gap-1.5">
        <button type="button" onClick={onSearch} className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-xl bg-surface px-2.5 text-small text-ink-2 transition-colors hover:bg-subtle">
          <Search className="h-3.5 w-3.5" aria-hidden />
          <span className="flex-1 text-left">Search</span>
          <Kbd>⌘K</Kbd>
        </button>
        <IconButton label="Add a task (N)" onClick={onAdd} className="rounded-xl bg-surface hover:bg-subtle">
          <Plus className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="space-y-0.5">
        {main.map((i) => (
          <NavLink key={i.href} item={i} active={at(i.href)} onClick={onNavigate} />
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-quiet">
        <p className="px-2 pb-1 text-meta font-medium text-ink-3">Courses</p>
        <div className="space-y-0.5">
          {activeCourses.map((c) => (
            <Link
              key={c.id}
              href={`/courses/${c.id}`}
              onClick={onNavigate}
              aria-current={at(`/courses/${c.id}`) ? "page" : undefined}
              className={cn("flex h-9 items-center gap-2.5 rounded-control px-2.5 text-body", at(`/courses/${c.id}`) ? "bg-surface font-semibold text-ink shadow-sm" : "text-ink-2 hover:bg-subtle hover:text-ink")}
            >
              <span className="grid w-4 place-items-center">
                <CourseDot color={c.color} />
              </span>
              <span className="min-w-0 flex-1 truncate" title={c.name ?? undefined}>
                {c.code}
              </span>
              {c.openCount > 0 && <span className="text-meta text-ink-3 tnum">{c.openCount}</span>}
            </Link>
          ))}
          {activeCourses.length === 0 && <p className="px-2 py-1 text-small text-ink-3">No courses</p>}
        </div>
      </div>
      <div className="space-y-0.5">
        {lower.map((i) => (
          <NavLink key={i.href} item={i} active={at(i.href)} onClick={onNavigate} />
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-line px-2 pt-3 text-meta text-ink-3">
        <span className="min-w-0 flex-1 truncate" title={user.isDemo ? undefined : user.email}>
          {user.isDemo ? "" : user.name || user.email}
        </span>
        <button
          type="button"
          className="hover:text-ink"
          onClick={async () => {
            try {
              await signOutBrowser();
              window.location.assign("/");
            } catch (error) {
              toast.error(error);
            }
          }}
        >
          Sign out
        </button>
      </div>
    </nav>
  );
}

function MobileTabs({ onMore }: { onMore: () => void }) {
  const pathname = usePathname();
  const { summary } = useAppData();
  const tabs: NavItem[] = [
    { href: "/today", label: "Today", destination: "today" },
    { href: "/upcoming", label: "Upcoming", destination: "upcoming" },
    { href: "/calendar", label: "Calendar", destination: "calendar" },
    { href: "/tasks", label: "Tasks", destination: "tasks" },
  ];
  const attention = (summary?.review ?? 0) + (summary?.conflicts ?? 0) + (summary?.sourceProblems.length ?? 0) + (summary?.unread ?? 0);
  return (
    <nav aria-label="Main" className="mobile-tabs pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-sidebar lg:hidden">
      <div className="mx-auto grid h-14 max-w-lg grid-cols-5">
        {tabs.map((t) => {
          const active = pathname === t.href || pathname.startsWith(`${t.href}/`);
          return (
            <Link key={t.href} data-destination={t.destination} href={t.href} aria-current={active ? "page" : undefined} className={cn("relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium", active ? "text-accent-text" : "text-ink-3")}>
              {t.destination && <AgendaIcon destination={t.destination} className="nav-glyph" />}
              {t.label}
            </Link>
          );
        })}
        <button type="button" data-tour="more" onClick={onMore} className="relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-ink-3">
          <MenuIcon className="h-5 w-5" strokeWidth={1.75} aria-hidden />
          More
          {attention > 0 && <span className="absolute right-[26%] top-2 h-2 w-2 rounded-full bg-danger" aria-label="Needs attention" />}
        </button>
      </div>
    </nav>
  );
}

function MoreSheet({ open, onClose, onSearch, onAdd }: { open: boolean; onClose: () => void; onSearch: () => void; onAdd: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 lg:hidden">
      <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden />
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Menu" className="anim-sheet pb-safe absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-panel bg-sidebar shadow-sheet">
        <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-line-strong" aria-hidden />
        <Sidebar
          onSearch={() => {
            onClose();
            onSearch();
          }}
          onAdd={() => {
            onClose();
            onAdd();
          }}
          onNavigate={onClose}
        />
      </div>
    </div>
  );
}

function DemoBar() {
  const { user } = useAppData();
  if (!user.isDemo) return null;
  const until = user.demoExpiresAt ? new Date(user.demoExpiresAt).toLocaleString("en-US", { timeZone: user.timezone, weekday: "short", hour: "numeric", minute: "2-digit" }) : null;
  return (
    <div data-demo-banner className="flex items-center gap-3 text-small">
      <details className="session-info relative">
        <summary className="w-fit cursor-pointer whitespace-nowrap py-1 font-medium text-ink-2">Demo session</summary>
        <div className="absolute left-0 top-full z-30 mt-2 w-52 rounded-control border border-line bg-surface p-3 text-small text-ink shadow-pop">
          <p>Fictional courses.{until ? ` Deleted ${until}.` : ""}</p>
          <Link href="/signup" className="mt-2 inline-block font-medium text-accent-text hover:underline sm:hidden">Create account</Link>
        </div>
      </details>
      <Link href="/signup" className="hidden whitespace-nowrap font-medium text-accent-text hover:underline sm:inline">Create account</Link>
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { user } = useAppData();
  const [palette, setPalette] = useState(false);
  const [adding, setAdding] = useState(false);
  const [help, setHelp] = useState(false);
  const [more, setMore] = useState(false);
  const pending = useRef<{ key: string; at: number } | null>(null);
  const openAdd = useCallback(() => setAdding(true), []);
  const openHelp = useCallback(() => setHelp(true), []);

  // Another account signed in here: what the last one didn't send is gone.
  useEffect(() => forgetUnsent(user.id), [user.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The tour covers the page: a search opened now would be under it.
      if (document.body.classList.contains("driver-active")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[aria-modal="true"]')) return;
      const g = pending.current && Date.now() - pending.current.at < 1200 ? pending.current.key : null;
      if (g === "g") {
        const to: Record<string, string> = { t: "/today", u: "/upcoming", c: "/calendar", a: "/tasks", s: "/settings", r: "/review" };
        pending.current = null;
        if (to[e.key]) {
          e.preventDefault();
          router.push(to[e.key]);
        }
        return;
      }
      if (e.key === "g") {
        pending.current = { key: "g", at: Date.now() };
        return;
      }
      if (e.key === "n" || e.key === "c") {
        e.preventDefault();
        setAdding(true);
      } else if (e.key === "/") {
        e.preventDefault();
        setPalette(true);
      } else if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  return (
    <div className="min-h-dvh">
      <div className="flex">
        <aside className="sticky top-0 hidden h-dvh w-[228px] shrink-0 bg-sidebar lg:block">
          <Sidebar onSearch={() => setPalette(true)} onAdd={openAdd} />
        </aside>
        <div className="min-w-0 flex-1">
          <header className={cn("app-header sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-line bg-canvas px-4 lg:static lg:h-9 lg:bg-sidebar lg:px-10", !user.isDemo && "lg:hidden")}>
            <Link href="/today" aria-label="Due Reminder — Today" className="text-ink lg:hidden">
              <LogoMark size={26} />
            </Link>
            <DemoBar />
            <div className="flex-1" />
            <IconButton className="lg:hidden" label="Search" onClick={() => setPalette(true)}>
              <Search className="h-[18px] w-[18px]" />
            </IconButton>
            <IconButton className="lg:hidden" label="Add a task" onClick={openAdd}>
              <Plus className="h-5 w-5" />
            </IconButton>
          </header>
          <main id="main" className="px-4 pb-28 pt-5 sm:px-6 lg:px-10 lg:pb-16 lg:pt-8">
            {children}
          </main>
        </div>
      </div>
      <MobileTabs onMore={() => setMore(true)} />
      <MoreSheet open={more} onClose={() => setMore(false)} onSearch={() => setPalette(true)} onAdd={openAdd} />
      <CommandPalette open={palette} onClose={() => setPalette(false)} onQuickAdd={openAdd} onShortcuts={openHelp} />
      <Dialog open={adding} onClose={() => setAdding(false)} title="Add a task">
        <QuickAdd autoFocus onAdded={() => setAdding(false)} className="pb-2" />
      </Dialog>
      <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts" size="sm">
        <dl className="divide-y divide-line">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4 py-2 text-body">
              <dt className="text-ink-2">{v}</dt>
              <dd className="flex shrink-0 gap-1">
                {k.split(" ").map((x, i) => (x === "·" || x === "/" ? <span key={i} className="text-ink-3">{x}</span> : <Kbd key={i}>{x}</Kbd>))}
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </div>
  );
}

export function AppShell({ user, children }: { user: AppUserDTO; children: ReactNode }) {
  return (
    <SWRConfig value={{ revalidateOnFocus: true, dedupingInterval: 1500 }}>
      <ToastProvider>
        <AppDataProvider user={user}>
          {/* No Suspense here: the (app) layout renders dynamically, and a boundary would hydrate after
              SWR data arrived (hydration mismatch in the counts). */}
          <InspectorProvider>
            <TourProvider>
              <Shell>{children}</Shell>
            </TourProvider>
          </InspectorProvider>
        </AppDataProvider>
      </ToastProvider>
    </SWRConfig>
  );
}
