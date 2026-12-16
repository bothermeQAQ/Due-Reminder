"use client";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import { dueParts } from "@/lib/tasks";
import type { IntegrationCatalogDTO, TaskDTO } from "@/lib/types";
import { CourseDot, Kbd, cn, useFocusTrap, useToast } from "@/components/ui";
import { useAppData } from "./AppData";
import { useInspector } from "./Inspector";

interface Cmd {
  id: string;
  group: "Tasks" | "Go to" | "Courses" | "Actions";
  label: string;
  hint?: string;
  keywords?: string;
  dot?: string | null;
  meta?: string;
  run: () => void | Promise<void>;
}

export function CommandPalette({ open, onClose, onQuickAdd, onShortcuts }: { open: boolean; onClose: () => void; onQuickAdd: () => void; onShortcuts: () => void }) {
  const router = useRouter();
  const { courses, tz } = useAppData();
  const inspector = useInspector();
  const { setPref } = useTheme();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ query: string; tasks: TaskDTO[] } | null>(null);
  const [idx, setIdx] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [now] = useState(() => Date.now());
  useFocusTrap(box, open, onClose);

  useEffect(() => {
    if (!open) return;
    const query = q.trim();
    const controller = new AbortController();
    const h = setTimeout(
      async () => {
        try {
          const tasks = await api<TaskDTO[]>(`/api/tasks?status=all&sort=due_asc${query ? `&q=${encodeURIComponent(query)}` : ""}`, { signal: controller.signal });
          if (!controller.signal.aborted) setResults({ query, tasks });
        } catch {
          if (!controller.signal.aborted) setResults(null);
        }
      },
      query ? 120 : 0,
    );
    return () => { clearTimeout(h); controller.abort(); };
  }, [q, open]);

  const commands = useMemo<Cmd[]>(() => {
    const go = (href: string) => () => {
      router.push(href);
    };
    const nav: Cmd[] = [
      { id: "today", group: "Go to", label: "Today", hint: "G T", run: go("/today") },
      { id: "upcoming", group: "Go to", label: "Upcoming", hint: "G U", run: go("/upcoming") },
      { id: "calendar", group: "Go to", label: "Calendar", hint: "G C", run: go("/calendar") },
      { id: "tasks", group: "Go to", label: "All tasks", hint: "G A", run: go("/tasks") },
      { id: "review", group: "Go to", label: "Review imports", keywords: "import syllabus", run: go("/review") },
      { id: "sources", group: "Go to", label: "Sources", keywords: "canvas gmail gradescope integrations connect", run: go("/sources") },
      { id: "notifications", group: "Go to", label: "Notifications", keywords: "reminders inbox", run: go("/notifications") },
      { id: "settings", group: "Go to", label: "Settings", keywords: "preferences account", hint: "G S", run: go("/settings") },
    ];
    const actions: Cmd[] = [
      { id: "add", group: "Actions", label: "Add a task", hint: "N", keywords: "new create", run: onQuickAdd },
      { id: "import", group: "Actions", label: "Import a syllabus or file", keywords: "upload pdf ics eml", run: go("/review?import=1") },
      {
        id: "sync",
        group: "Actions",
        label: "Sync all sources now",
        keywords: "refresh canvas gmail",
        run: async () => {
          const cat = await api<IntegrationCatalogDTO[]>("/api/integrations");
          const conns = cat.flatMap((c) => c.connections).filter((c) => c.status !== "authorization_required");
          toast(`Syncing ${conns.length} source${conns.length === 1 ? "" : "s"}…`);
          const res = await Promise.allSettled(conns.map((c) => api(`/api/integrations/${c.id}/sync`, { method: "POST" })));
          await refreshAll();
          const failed = res.filter((r) => r.status === "rejected").length;
          toast(failed ? `${failed} source(s) couldn't sync — see Sources` : "All sources synced");
        },
      },
      { id: "light", group: "Actions", label: "Appearance: Light", keywords: "theme", run: () => setPref("light") },
      { id: "dark", group: "Actions", label: "Appearance: Dark", keywords: "theme", run: () => setPref("dark") },
      { id: "system", group: "Actions", label: "Appearance: Match system", keywords: "theme auto", run: () => setPref("system") },
      { id: "keys", group: "Actions", label: "Keyboard shortcuts", hint: "?", run: onShortcuts },
      { id: "calendar-export", group: "Actions", label: "Subscribe in Google/Apple Calendar", keywords: "ics export feed", run: go("/settings#calendar") },
    ];
    const cs: Cmd[] = courses.map((c) => ({ id: `c-${c.id}`, group: "Courses", label: c.code, meta: c.name ?? undefined, keywords: `${c.name ?? ""} ${c.aliases.join(" ")}`, dot: c.color, run: go(`/courses/${c.id}`) }));
    return [...nav, ...actions, ...cs];
  }, [courses, router, onQuickAdd, onShortcuts, setPref, toast]);

  const items = useMemo<Cmd[]>(() => {
    const query = q.trim().toLowerCase();
    const match = (c: Cmd) => !query || `${c.label} ${c.keywords ?? ""} ${c.meta ?? ""}`.toLowerCase().includes(query);
    // Never run a result from the previous query while the new search is pending.
    const tasks = results?.query === q.trim() ? results.tasks : [];
    const taskCmds: Cmd[] = tasks
      .filter((t) => t.lifecycle === "active" || query)
      .slice(0, query ? 8 : 5)
      .map((t) => {
        const d = dueParts(t, tz, now);
        return { id: `t-${t.id}`, group: "Tasks", label: t.title, dot: t.course?.color, meta: `${t.course?.code ?? "No course"} · ${d.day}${d.time ? ` ${d.time}` : ""}`, run: () => inspector.open(t.id) };
      });
    const rest = commands.filter(match);
    return query ? [...taskCmds, ...rest] : [...rest.filter((c) => c.group !== "Courses"), ...taskCmds];
  }, [q, results, commands, inspector, tz, now]);

  const sel = Math.min(idx, Math.max(0, items.length - 1));
  useEffect(() => {
    list.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);
  if (!open) return null;

  const run = async (c: Cmd) => {
    onClose();
    try {
      await c.run();
    } catch (e) {
      toast.error(e);
    }
  };
  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center px-3 pt-[12vh]">
      <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden />
      <div ref={box} role="dialog" aria-modal="true" aria-label="Command palette" className="anim-pop relative w-full max-w-xl overflow-hidden rounded-panel border border-line bg-surface shadow-pop">
        <div className="flex items-center gap-2.5 border-b border-line px-3.5">
          <Search className="h-4 w-4 shrink-0 text-ink-3" aria-hidden />
          <input
            data-autofocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((i) => Math.max(0, Math.min(items.length - 1, i + 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && items[sel]) {
                e.preventDefault();
                run(items[sel]);
              }
            }}
            placeholder="Search"
            aria-label="Search"
            aria-controls="palette-list"
            aria-activedescendant={items[sel] ? `cmd-${items[sel].id}` : undefined}
            className="h-12 min-w-0 flex-1 bg-transparent text-body-lg text-ink placeholder:text-ink-3 focus:outline-none"
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul id="palette-list" ref={list} role="listbox" className="scroll-quiet max-h-[min(60vh,420px)] overflow-y-auto p-1.5">
          {items.length === 0 && <li className="px-3 py-6 text-center text-small text-ink-3">Nothing matches “{q}”.</li>}
          {items.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <li key={c.id}>
                {header && <p className="px-2.5 pb-1 pt-2.5 text-meta font-medium text-ink-3">{header}</p>}
                <div
                  id={`cmd-${c.id}`}
                  data-idx={i}
                  role="option"
                  aria-selected={i === sel}
                  onMouseMove={() => setIdx(i)}
                  onClick={() => run(c)}
                  className={cn("flex cursor-default items-center gap-2.5 rounded-[5px] px-2.5 py-2 text-body", i === sel ? "bg-subtle text-ink" : "text-ink-2")}
                >
                  {c.dot !== undefined && <CourseDot color={c.dot} />}
                  <span className="min-w-0 truncate">{c.label}</span>
                  {c.meta && <span className="min-w-0 truncate text-small text-ink-3 tnum">{c.meta}</span>}
                  {c.hint && (
                    <span className="ml-auto flex gap-1">
                      {c.hint.split(" ").map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
