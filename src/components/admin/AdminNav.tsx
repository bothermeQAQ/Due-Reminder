"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { useApi } from "@/lib/api";
import type { StaffOverviewDTO } from "@/lib/chat-types";
import { Empty, ErrorText, PageTitle, Skeleton, cn } from "@/components/ui";

const StaffContext = createContext<StaffOverviewDTO | null>(null);
export function useStaffOverview() {
  return { data: useContext(StaffContext) };
}

export function AdminNav({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { data, error } = useApi<StaffOverviewDTO>("/api/admin/chats", { refreshInterval: 30_000 });
  if (error) return <ErrorText error={error} />;
  if (!data) return <Skeleton rows={4} />;
  const admin = data.admin;
  // Discard cached emails, reports and open decisions if a moderator loses a chat or a role.
  const scope = admin ? "admin" : data.rooms.map((r) => r.id).sort().join(",");
  const adminOnly = /^\/admin\/(schools|bans|activity)(\/|$)/.test(pathname);
  const tabs = [
    { href: "/admin/requests", label: "Requests", count: data?.counts.requests },
    { href: "/admin/reports", label: "Reports", count: (data?.counts.reports ?? 0) + (data?.counts.held ?? 0) },
    { href: "/admin/chats", label: "Chats" },
    ...(admin
      ? [
          { href: "/admin/schools", label: "Schools" },
          { href: "/admin/bans", label: "Bans" },
          { href: "/admin/activity", label: "Activity" },
        ]
      : []),
  ];
  return (
    <>
      <PageTitle title="Moderation" className="mb-4" />
      <nav aria-label="Moderation" className="scroll-quiet -mx-1 mb-6 flex gap-1 overflow-x-auto border-b border-line px-1">
        {tabs.map((t) => {
          const active = pathname === t.href || pathname.startsWith(`${t.href}/`);
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={cn("-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-body pointer-coarse:h-11", active ? "border-accent font-semibold text-ink" : "border-transparent text-ink-2 hover:text-ink")}
            >
              {t.label}
              {!!t.count && <span className="text-meta text-ink-3 tnum">{t.count}</span>}
            </Link>
          );
        })}
      </nav>
      <StaffContext.Provider value={data}>
        <SWRConfig key={scope} value={{ provider: () => new Map() }}>
          {adminOnly && !admin ? <Empty>Not found.</Empty> : children}
        </SWRConfig>
      </StaffContext.Provider>
    </>
  );
}
