"use client";
/** "Copy for AI": the open deadlines and exams in a scope, as a prompt on the clipboard (src/lib/copy-for-ai.ts). */
import { ChevronDown, Copy } from "lucide-react";
import { useCallback, useState } from "react";
import { useApi } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { promptForAI, type AIScope } from "@/lib/copy-for-ai";
import type { TaskDTO } from "@/lib/types";
import { Button, Menu, useToast } from "@/components/ui";
import { useAppData } from "./AppData";

/** The open-task list Upcoming loads too, so the two share one cached copy. */
export const OPEN_TASKS = "/api/tasks?status=open&sort=due_asc";

/** Copies a scope's prompt. Call it from the click itself, with tasks already loaded. */
export function useCopyForAI() {
  const toast = useToast();
  const { tz } = useAppData();
  return useCallback(
    async (tasks: TaskDTO[], scope: AIScope) => {
      const prompt = promptForAI(tasks, scope, tz, Date.now());
      if (!prompt) return toast("Nothing to copy");
      if (!(await copyText(prompt.text))) return toast.error("Couldn’t copy");
      try {
        if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) navigator.vibrate?.(10);
      } catch {
        // Haptics are optional.
      }
      toast(prompt.count === 1 ? "Copied 1 task" : `Copied ${prompt.count} tasks`);
    },
    [toast, tz],
  );
}

function CopyLabel() {
  return (
    <>
      <Copy className="h-3.5 w-3.5 text-ink-3" aria-hidden />
      Copy for AI
    </>
  );
}

/**
 * The page's scopes, in order (the page's own first). Without `tasks`, the open-task list is loaded
 * when the button is first pointed at or focused, so it is ready by the time a scope is chosen.
 */
export function CopyForAIMenu({ scopes, tasks }: { scopes: Array<{ label: string; scope: AIScope }>; tasks?: TaskDTO[] }) {
  const [wanted, setWanted] = useState(false);
  const { data, error, mutate } = useApi<TaskDTO[]>(!tasks && wanted ? OPEN_TASKS : null);
  const list = tasks ?? (error ? undefined : data);
  const toast = useToast();
  const copy = useCopyForAI();
  const { savingTasks } = useAppData();
  const want = () => setWanted(true);
  return (
    <Menu
      label="Copy for AI"
      items={
        error && !tasks
          ? [{ label: "Retry loading tasks", onSelect: () => void mutate().catch((e) => toast.error(e)) }]
          : scopes.map((s) => ({ label: s.label, disabled: !list || savingTasks, onSelect: () => void (list && copy(list, s.scope)) }))
      }
      trigger={({ onClick, ...p }) => (
        <Button
          size="sm"
          {...p}
          onPointerEnter={want}
          onFocus={want}
          onClick={() => {
            want();
            onClick();
          }}
        >
          <CopyLabel />
          <ChevronDown className="-mr-0.5 h-3.5 w-3.5 text-ink-3" aria-hidden />
        </Button>
      )}
    />
  );
}

/** One scope, no menu (a course page). */
export function CopyForAIButton({ scope, tasks }: { scope: AIScope; tasks: TaskDTO[] | undefined }) {
  const copy = useCopyForAI();
  const { savingTasks } = useAppData();
  return (
    <Button disabled={!tasks || savingTasks} onClick={() => void (tasks && copy(tasks, scope))}>
      <CopyLabel />
    </Button>
  );
}
