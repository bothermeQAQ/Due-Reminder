"use client";
import type { ReactNode } from "react";
import { mutate } from "swr";
import { fmtDate, relative } from "@/lib/format";
import type { StaffRoomRef } from "@/lib/chat-types";
import { useAppData } from "@/components/app/AppData";
import { cn } from "@/components/ui";

export function Ago({ iso }: { iso: string | null | undefined }) {
  const { tz } = useAppData();
  if (!iso) return null;
  return (
    <time dateTime={iso} title={fmtDate(iso, tz, { withYear: true })} className="tnum">
      {relative(iso)}
    </time>
  );
}

export function roomName(r: Pick<StaffRoomRef, "courseCode" | "termLabel" | "school">) {
  return `${r.courseCode} · ${r.termLabel} · ${r.school}`;
}

/** One item in a staff queue: hairline-separated, no card chrome. */
export function Item({ children, className }: { children: ReactNode; className?: string }) {
  return <li className={cn("border-b border-line py-4 first:pt-0 last:border-0", className)}>{children}</li>;
}

export function Meta({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-small text-ink-3", className)}>{children}</p>;
}

/** Queue counts in the sidebar and tabs follow every staff decision. */
export function refreshStaffCounts() {
  void mutate("/api/admin/chats");
  void mutate("/api/summary");
}
