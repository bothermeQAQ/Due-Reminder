/** The highlight and bubble behind the first-run tour, loaded only when a tour starts. */
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";

export interface TourStep {
  id: string;
  target: () => HTMLElement | null;
  title: string;
  /** One line, or a short list where one place holds several things. */
  text?: string;
  items?: Array<[label: string, text: string]>;
  side: "top" | "right" | "bottom" | "left";
  align: "start" | "center" | "end";
}

/** At least half on screen, so a step never points at something hidden or scrolled away. */
export function isShown(el: HTMLElement | null): el is HTMLElement {
  if (!el?.isConnected) return false;
  const r = el.getBoundingClientRect();
  const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
  return r.width > 4 && r.height > 4 && w >= Math.min(r.width, window.innerWidth) / 2 && h >= Math.min(r.height, window.innerHeight) / 2;
}

/** Shows the steps. `onEnd` runs once, however the student leaves; the returned function closes without it. */
export function runTour(steps: TourStep[], onEnd: () => void): () => void {
  let stopped = false;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const d: Driver = driver({
    animate: !calm,
    smoothScroll: false,
    duration: 200,
    allowScroll: false,
    // A stray click shouldn't end something that shows itself once.
    overlayClickBehavior: "none",
    disableActiveInteraction: true,
    overlayColor: "#18181b",
    overlayOpacity: 0.45,
    stagePadding: 6,
    stageRadius: 10,
    popoverOffset: 10,
    popoverClass: "dr-tour",
    showProgress: steps.length > 1,
    progressText: "{{current}} of {{total}}",
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Done",
    closeBtnLabel: "Skip tour",
    steps: steps.map((s, i) => ({
      element: () => s.target() ?? document.body,
      popover: {
        title: s.title,
        description: s.text ?? " ",
        side: s.side,
        align: s.align,
        showButtons: [...(i > 0 ? (["previous"] as const) : []), "next", ...(i < steps.length - 1 ? (["close"] as const) : [])],
      },
    })),
    onPopoverRender: (p) => {
      p.wrapper.setAttribute("aria-modal", "true");
      p.closeButton.textContent = "Skip";
      p.footerButtons.prepend(p.closeButton);
      const items = steps[d.getActiveIndex() ?? 0]?.items;
      if (items) {
        const list = document.createElement("dl");
        for (const [label, text] of items) {
          const dt = document.createElement("dt");
          const dd = document.createElement("dd");
          dt.textContent = label;
          dd.textContent = text;
          list.append(dt, dd);
        }
        p.description.replaceChildren(list);
      }
    },
    // Never flush with the edge of a phone, nor past it on a short one.
    onPopoverPositioned: (p) => {
      p.wrapper.style.translate = "none";
      const r = p.wrapper.getBoundingClientRect();
      const dx = r.right > window.innerWidth - 12 ? window.innerWidth - 12 - r.right : r.left < 12 ? 12 - r.left : 0;
      const dy = r.bottom > window.innerHeight - 8 ? Math.max(8 - r.top, window.innerHeight - 8 - r.bottom) : r.top < 8 ? 8 - r.top : 0;
      if (dx || dy) p.wrapper.style.translate = `${dx}px ${dy}px`;
    },
    onDestroyed: () => {
      if (stopped) return;
      stopped = true;
      onEnd();
    },
  });
  d.drive();
  return () => {
    if (stopped) return;
    stopped = true;
    d.destroy();
  };
}
