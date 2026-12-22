"use client";
/** Shared, cached app data (user, courses, current term, nav counts) + task mutations with undo. */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import type { AppUserDTO, CourseDTO, SettingsDTO, SummaryDTO, TaskDTO, TaskDetailDTO, TermDTO } from "@/lib/types";
import { useToast } from "@/components/ui";

interface AppData {
  savingTasks: boolean;
  writeTasks: (action: () => Promise<void>) => Promise<void>;
  user: AppUserDTO;
  tz: string;
  courses: CourseDTO[];
  coursesLoaded: boolean;
  activeCourses: CourseDTO[];
  term: TermDTO | null;
  terms: TermDTO[];
  settings: SettingsDTO | undefined;
  summary: SummaryDTO | undefined;
}

const Ctx = createContext<AppData | null>(null);

export function AppDataProvider({ user, children }: { user: AppUserDTO; children: ReactNode }) {
  // A list and its inspector share one clipboard. Wait for in-flight task edits from either.
  const [writes, setWrites] = useState(0);
  const writeTasks = useCallback(async (action: () => Promise<void>) => {
    setWrites((n) => n + 1);
    try {
      await action();
    } finally {
      setWrites((n) => n - 1);
    }
  }, []);
  const { data: courses } = useApi<CourseDTO[]>("/api/courses");
  const { data: terms } = useApi<{ terms: TermDTO[] }>("/api/terms");
  const { data: settings } = useApi<SettingsDTO>("/api/settings");
  const { data: summary } = useApi<SummaryDTO>("/api/summary", { refreshInterval: 60_000 });
  const value = useMemo<AppData>(() => {
    const tz = settings?.user.timezone ?? user.timezone;
    const list = courses ?? [];
    const term = terms?.terms.find((t) => t.id === settings?.currentTermId) ?? null;
    return { savingTasks: writes > 0, writeTasks, user, tz, courses: list, coursesLoaded: !!courses, activeCourses: list.filter((c) => !c.archived), term, terms: terms?.terms ?? [], settings, summary };
  }, [writes, writeTasks, user, courses, terms, settings, summary]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppData(): AppData {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAppData outside AppDataProvider");
  return c;
}

/** Task mutations. Every destructive or state change offers Undo (audit C2). */
export function useTaskActions() {
  const toast = useToast();
  const { writeTasks } = useAppData();
  const bulk = useCallback(
    (ids: string[], action: string, extra: Record<string, unknown> = {}) =>
      writeTasks(async () => {
        await api("/api/tasks/bulk", { method: "POST", json: { ids, action, ...extra } });
        await refreshAll();
      }),
    [writeTasks],
  );
  const setDone = useCallback(
    async (tasks: TaskDTO[], done: boolean) => {
      const ids = tasks.map((t) => t.id);
      try {
        await bulk(ids, done ? "done" : "open");
        const what = tasks.length === 1 ? `“${tasks[0].title}”` : `${tasks.length} tasks`;
        toast.undo(done ? `${what} done` : `${what} reopened`, () => bulk(ids, done ? "open" : "done"));
      } catch (e) {
        toast.error(e);
      }
    },
    [bulk, toast],
  );
  const remove = useCallback(
    async (tasks: TaskDTO[]) => {
      const ids = tasks.map((t) => t.id);
      try {
        await bulk(ids, "delete");
        toast.undo(tasks.length === 1 ? `Deleted “${tasks[0].title}”` : `Deleted ${tasks.length} tasks`, () => bulk(ids, "restore"));
      } catch (e) {
        toast.error(e);
      }
    },
    [bulk, toast],
  );
  const update = useCallback(
    async (t: TaskDTO, patch: Record<string, unknown>, opts: { undo?: Record<string, unknown>; message?: string } = {}) => {
      try {
        const key = `/api/tasks/${t.id}`;
        const save = (fields: Record<string, unknown>) =>
          writeTasks(async () => {
            const data = await api<TaskDetailDTO>(key, { method: "PATCH", json: fields });
            await refreshAll({ key, data });
          });
        await save(patch);
        const undo = opts.undo;
        if (undo) {
          toast.undo(opts.message ?? "Saved", () => save(undo));
        } else if (opts.message) toast(opts.message);
      } catch (e) {
        toast.error(e);
        throw e;
      }
    },
    [toast, writeTasks],
  );
  const moveCourse = useCallback(
    async (tasks: TaskDTO[], courseId: string | null) => {
      try {
        await bulk(
          tasks.map((t) => t.id),
          "set_course",
          { courseId },
        );
        toast(`Moved ${tasks.length === 1 ? "1 task" : `${tasks.length} tasks`}`);
      } catch (e) {
        toast.error(e);
      }
    },
    [bulk, toast],
  );
  return { setDone, remove, update, moveCourse };
}
