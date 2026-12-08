"use client";
import { ChevronRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button, Empty, Kbd, Menu, SectionHeading, cn } from "@/components/ui";
import { useAppData, useTaskActions } from "@/components/app/AppData";
import { useInspector } from "@/components/app/Inspector";
import { isComplete, windowEnd, type Group } from "@/lib/tasks";
import type { TaskDTO } from "@/lib/types";
import { TaskRow, type RowActions } from "./TaskRow";

export interface ListGroup extends Group {
  /** Start collapsed (e.g. "Past", "Done"). */
  collapsed?: boolean;
  /** Override the row's date display for this group. */
  dateMode?: "day" | "time";
  aside?: ReactNode;
  /** Show the heading with this line when the group is empty (e.g. "Nothing else is due today."). */
  emptyText?: string;
}

function typing(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  return (
    !!el &&
    (el.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))
  );
}

/**
 * Grouped task list with keyboard navigation (j/k ↑/↓, Enter, x, e, ⌫), multi-select
 * (⌘/Ctrl-click, Shift-click, Shift+j/k) and a bulk action bar. One list per page is `primary` and
 * owns the keyboard.
 */
export function TaskList({
  groups,
  now,
  showCourse = true,
  empty,
  primary = true,
  bare,
  className,
}: {
  groups: ListGroup[];
  now: number;
  showCourse?: boolean;
  empty?: ReactNode;
  primary?: boolean;
  /** No group headings (a single list whose context is already on the page). */
  bare?: boolean;
  className?: string;
}) {
  const { tz, activeCourses } = useAppData();
  const inspector = useInspector();
  const { setDone, remove, moveCourse } = useTaskActions();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const isCollapsed = useCallback(
    (g: ListGroup) => collapsed[g.key] ?? !!g.collapsed,
    [collapsed],
  );
  const visible = useMemo(
    () => groups.flatMap((g) => (isCollapsed(g) ? [] : g.items)),
    [groups, isCollapsed],
  );
  const [focusId, setFocusId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep focus/selection pointing at tasks that still exist.
  const ids = useMemo(() => new Set(visible.map((t) => t.id)), [visible]);
  const focus = focusId && ids.has(focusId) ? focusId : null;
  const sel = useMemo(
    () => new Set([...selected].filter((id) => ids.has(id))),
    [selected, ids],
  );
  const selTasks = useMemo(
    () => visible.filter((t) => sel.has(t.id)),
    [visible, sel],
  );

  const actions: RowActions = useMemo(
    () => ({
      open: (t, focus) => {
        setFocusId(t.id);
        inspector.open(t.id, { focus });
      },
      toggle: (t) => setDone([t], !(t.status === "done")),
      remove: (t) => remove([t]),
      editDate: (t) => {
        setFocusId(t.id);
        inspector.open(t.id, { focus: "date" });
      },
    }),
    [inspector, setDone, remove],
  );

  const onPointerSelect = useCallback(
    (t: TaskDTO, e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey) {
        setSelected((s) => {
          const n = new Set(s);
          if (n.has(t.id)) n.delete(t.id);
          else n.add(t.id);
          return n;
        });
        anchor.current = t.id;
        return true;
      }
      if (e.shiftKey) {
        const a = visible.findIndex(
          (x) => x.id === (anchor.current ?? focus ?? t.id),
        );
        const b = visible.findIndex((x) => x.id === t.id);
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelected(
          new Set(visible.slice(Math.max(0, lo), hi + 1).map((x) => x.id)),
        );
        return true;
      }
      return false;
    },
    [visible, focus],
  );

  const scrollTo = (id: string) =>
    listRef.current
      ?.querySelector(`[data-task-id="${id}"]`)
      ?.scrollIntoView({ block: "nearest" });

  useEffect(() => {
    if (!primary) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (!visible.length) return;
      const i = focus ? visible.findIndex((t) => t.id === focus) : -1;
      const cur = i >= 0 ? visible[i] : null;
      const move = (d: number) => {
        e.preventDefault();
        const ni =
          i < 0
            ? d > 0
              ? 0
              : visible.length - 1
            : Math.min(visible.length - 1, Math.max(0, i + d));
        const nt = visible[ni];
        setFocusId(nt.id);
        scrollTo(nt.id);
        if (e.shiftKey) {
          setSelected((s) => new Set([...s, ...(cur ? [cur.id] : []), nt.id]));
        }
        if (inspector.openId) inspector.open(nt.id);
      };
      switch (e.key) {
        case "j":
        case "J":
        case "ArrowDown":
          return move(1);
        case "k":
        case "K":
        case "ArrowUp":
          return move(-1);
        case "Enter":
        case "o":
          if (cur) {
            e.preventDefault();
            inspector.open(cur.id);
          }
          return;
        case "x":
          if (selTasks.length) {
            e.preventDefault();
            const allDone = selTasks.every((t) => t.status === "done");
            setDone(selTasks, !allDone);
          } else if (cur) {
            e.preventDefault();
            setDone([cur], cur.status !== "done");
          }
          return;
        case "e":
          if (cur) {
            e.preventDefault();
            inspector.open(cur.id, { focus: "date" });
          }
          return;
        case "Backspace":
        case "Delete":
          if (selTasks.length) {
            e.preventDefault();
            remove(selTasks);
            setSelected(new Set());
          } else if (cur) {
            e.preventDefault();
            const next = visible[i + 1] ?? visible[i - 1];
            remove([cur]);
            setFocusId(next?.id ?? null);
          }
          return;
        case "s":
          if (cur) {
            e.preventDefault();
            setSelected((s) => {
              const n = new Set(s);
              if (n.has(cur.id)) n.delete(cur.id);
              else n.add(cur.id);
              return n;
            });
          }
          return;
        case "Escape":
          if (sel.size) {
            e.preventDefault();
            setSelected(new Set());
          }
          return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [primary, visible, focus, sel, selTasks, inspector, setDone, remove]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  if (total === 0) return <>{empty ?? <Empty>Nothing here.</Empty>}</>;

  return (
    <div ref={listRef} className={className}>
      {groups.map((g) =>
        g.items.length === 0 && !g.emptyText ? null : (
          <section key={g.key} aria-label={g.label} className="pt-3 first:pt-0">
            {!bare && (
              <button
                type="button"
                className="block w-full text-left"
                onClick={() =>
                  setCollapsed((c) => ({ ...c, [g.key]: !isCollapsed(g) }))
                }
                aria-expanded={!isCollapsed(g)}
              >
                <SectionHeading
                  className="px-2 pt-0 pb-1"
                  count={g.items.length || undefined}
                  tone={g.tone}
                  aside={g.aside}
                >
                  <span className="inline-flex items-baseline gap-1">
                    <ChevronRight
                      className={cn(
                        "-ml-1 h-3.5 w-3.5 self-center text-ink-3 transition-transform",
                        !isCollapsed(g) && "rotate-90",
                      )}
                      aria-hidden
                    />
                    {g.label}
                    {g.sub && (
                      <span className="font-normal text-ink-3"> · {g.sub}</span>
                    )}
                  </span>
                </SectionHeading>
              </button>
            )}
            {!isCollapsed(g) && g.items.length === 0 && (
              <p className="px-2 py-2.5 text-small text-ink-3">
                {g.emptyText}
              </p>
            )}
            {!isCollapsed(g) && g.items.length > 0 && (
              <ul role="list">
                {g.items.map((t) => (
                  <TaskRow
                    key={t.id}
                    task={t}
                    tz={tz}
                    now={now}
                    actions={actions}
                    focused={focus === t.id}
                    selected={sel.has(t.id)}
                    active={inspector.openId === t.id}
                    showCourse={showCourse}
                    inOverdueGroup={g.key === "overdue"}
                    dateMode={g.dateMode ?? (g.weekEnd != null && (windowEnd(t) ?? Infinity) <= g.weekEnd ? "week" : "day")}
                    onPointerSelect={onPointerSelect}
                  />
                ))}
              </ul>
            )}
          </section>
        ),
      )}
      {sel.size > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+64px)] z-30 flex justify-center px-4 md:bottom-5">
          <div
            role="toolbar"
            aria-label="Selected tasks"
            className="anim-pop pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-panel border border-line bg-surface p-1.5 pl-3 shadow-pop"
          >
            <span className="mr-1 text-small font-medium text-ink tnum">
              {sel.size} selected
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setDone(selTasks, !selTasks.every(isComplete))}
            >
              {selTasks.every(isComplete) ? "Reopen" : "Mark done"} <Kbd>X</Kbd>
            </Button>
            <Menu
              label="Move to course"
              align="start"
              items={[
                ...activeCourses.map((c) => ({
                  label: c.code,
                  onSelect: () => moveCourse(selTasks, c.id),
                })),
                "divider" as const,
                {
                  label: "No course",
                  onSelect: () => moveCourse(selTasks, null),
                },
              ]}
              trigger={(p) => (
                <Button size="sm" variant="ghost" {...p}>
                  Move to…
                </Button>
              )}
            />
            <Button
              size="sm"
              variant="ghost"
              className="text-danger"
              onClick={() => {
                remove(selTasks);
                setSelected(new Set());
              }}
            >
              Delete
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelected(new Set())}
            >
              Clear <Kbd>Esc</Kbd>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
