"use client";
/**
 * The first-run tour: a few places a new student wouldn't guess, shown once on Today and again from Settings.
 * The one exception to "no teaching copy" (docs/DESIGN_SYSTEM.md, section 8). The iOS app has the same steps
 * (ios/DueReminder/Features/TourView.swift).
 */
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { mutate } from "swr";
import { api, useApi } from "@/lib/api";
import type { ChatHomeDTO } from "@/lib/chat-types";
import type { TourStep } from "@/lib/tour-driver";
import type { DashboardDTO, SettingsDTO, TaskDTO } from "@/lib/types";
import { useAppData } from "./AppData";
import { OPEN_TASKS } from "./CopyForAI";
import { useInspector } from "./Inspector";

const WIDE = "(min-width: 1024px)";
const TEXT = {
  sources: "Canvas, syllabi and course sites",
  review: "Unclear dates wait here for you to confirm",
  chats: "Classmates in the same course",
};

const target = (name: string) => () => document.querySelector<HTMLElement>(`[data-tour="${name}"]`);

function tourSteps({ wide, hasTasks, canChat }: { wide: boolean; hasTasks: boolean; canChat: boolean }): TourStep[] {
  const copy: TourStep[] = hasTasks ? [{ id: "copy", target: target("copy"), title: "Copy for AI", text: "Paste your deadlines into any AI assistant", side: "bottom", align: "end" }] : [];
  const add: TourStep = { id: "add", target: target("add"), title: "Add a task in one line", text: "“HW 5 Friday 5pm” sets the date and time", side: "bottom", align: "start" };
  if (!wide) {
    // Phones keep all three under More, so it is pointed at once.
    const items: TourStep["items"] = [["Sources", TEXT.sources], ["Review", TEXT.review], ...(canChat ? ([["Class chats", TEXT.chats]] as Array<[string, string]>) : [])];
    return [add, ...copy, { id: "more", target: target("more"), title: "More", items, side: "top", align: "end" }];
  }
  return [
    add,
    { id: "sources", target: target("sources"), title: "Sources", text: TEXT.sources, side: "right", align: "center" },
    { id: "review", target: target("review"), title: "Review", text: TEXT.review, side: "right", align: "center" },
    ...copy,
    ...(canChat ? [{ id: "chats", target: target("chats"), title: "Class chats", text: TEXT.chats, side: "right", align: "center" } as TourStep] : []),
  ];
}

/** Something else has the student's attention: an open layer, or a line being typed. */
function busy() {
  const el = document.activeElement;
  return !!document.querySelector('[aria-modal="true"], [role="menu"]') || (!!el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) || document.visibilityState !== "visible";
}

const Ctx = createContext<{ replay: () => void }>({ replay: () => {} });

export function TourProvider({ children }: { children: ReactNode }) {
  const { user, settings } = useAppData();
  const { openId } = useInspector();
  const router = useRouter();
  const pathname = usePathname();
  const [asked, setAsked] = useState(false);
  const [ended, setEnded] = useState(false);
  const wanted = pathname === "/today" && (asked || (!ended && !user.isDemo && settings?.tourSeen.web === false));
  const { data: dash } = useApi<DashboardDTO>(wanted ? "/api/dashboard?windows=1" : null);
  const { data: tasks, error: tasksError } = useApi<TaskDTO[]>(wanted ? OPEN_TASKS : null);
  const { data: chats, error: chatsError } = useApi<ChatHomeDTO>(wanted && !user.isDemo ? "/api/chats" : null);
  const ready = wanted && !openId && !!dash && !!(tasks || tasksError) && !!(chats || chatsError || user.isDemo);

  // Read when the tour starts: a refresh behind it must not restart it.
  const has = useRef({ hasTasks: false, canChat: false });
  useLayoutEffect(() => {
    has.current = { hasTasks: !!tasks?.length, canChat: !!chats && (!chats.ineligible || chats.rooms.length > 0) };
  });

  const end = useCallback(() => {
    setAsked(false);
    setEnded(true);
    // If this fails it stays closed here, and shows once more on the next visit.
    void api<SettingsDTO>("/api/settings", { method: "PATCH", json: { tourSeen: "web" } })
      .then((s) => mutate("/api/settings", s, { revalidate: false }))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!ready) return;
    const wide = window.matchMedia(WIDE);
    let timer = 0;
    let off = false;
    let stop: (() => void) | null = null;
    const start = async () => {
      const { runTour, isShown } = await import("@/lib/tour-driver");
      if (off) return;
      // Asked after loading, right before it shows: on a slow connection the student may have started something.
      if (busy()) {
        timer = window.setTimeout(start, 800);
        return;
      }
      window.scrollTo(0, 0);
      const steps = tourSteps({ wide: wide.matches, ...has.current }).filter((s) => isShown(s.target()));
      if (steps.length)
        stop = runTour(steps, () => {
          stop = null;
          end();
        });
    };
    // The places it points at move when the layout changes, so it begins again there.
    const relayout = () => {
      if (!stop) return;
      stop();
      stop = null;
      timer = window.setTimeout(start, 300);
    };
    timer = window.setTimeout(start, 500);
    wide.addEventListener("change", relayout);
    return () => {
      off = true;
      window.clearTimeout(timer);
      wide.removeEventListener("change", relayout);
      // Left Today in the middle of it, with the browser's Back button for example: that counts as a skip.
      if (stop) {
        stop();
        end();
      }
    };
  }, [ready, end]);

  const value = useMemo(
    () => ({
      replay: () => {
        setAsked(true);
        router.push("/today");
      },
    }),
    [router],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTour = () => useContext(Ctx);
