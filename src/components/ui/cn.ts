import { extendTailwindMerge } from "tailwind-merge";

/** Our custom type scale must be known to tailwind-merge, or `text-small` would be mistaken for a colour. */
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ["meta", "small", "body", "body-lg", "section", "title", "display"] },
  },
});

/** Join class names; later Tailwind classes override earlier conflicting ones (`w-full` + `w-auto` → `w-auto`). */
export function cn(...c: Array<string | false | null | undefined>) {
  return twMerge(c.filter(Boolean).join(" "));
}
