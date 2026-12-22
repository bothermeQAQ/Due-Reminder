"use client";
import { useApi } from "@/lib/api";
import type { StaffActionDTO } from "@/lib/chat-types";
import { Empty, LoadError, Skeleton } from "@/components/ui";
import { Ago } from "@/components/admin/bits";

export default function ActivityPage() {
  const { data, error, mutate } = useApi<{ actions: StaffActionDTO[] }>("/api/admin/chats/log");
  return (
    <div>
      {error && <LoadError error={error} retry={() => mutate()} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && data.actions.length === 0 && <Empty>No activity</Empty>}
      <ul>
        {data?.actions.map((a) => (
          <li key={a.id} className="border-b border-line py-2.5 last:border-0">
            <p className="text-body text-ink">
              {a.action}
              {a.target && <span className="text-ink-2"> · {a.target}</span>}
            </p>
            <p className="text-meta text-ink-3">
              {[a.room, a.detail, a.actor ?? "Former staff"].filter(Boolean).join(" · ")} · <Ago iso={a.createdAt} />
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
