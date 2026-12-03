/** Course identity colors for dots and calendar markers. */
export const COURSE_COLORS = ["#7DA2BF", "#7FAFA4", "#CD8DAF", "#A594C2", "#C39C92", "#72B6C1"] as const;

export const COURSE_COLOR_NAMES = ["Mist blue", "Sea glass", "Blossom pink", "Wisteria", "Tea rose", "Aqua"] as const;
const courseSurfaces: Record<string, string> = {
  [COURSE_COLORS[0]]: "var(--course-mist)",
  [COURSE_COLORS[1]]: "var(--course-sage)",
  [COURSE_COLORS[2]]: "var(--course-rose)",
  [COURSE_COLORS[3]]: "var(--course-wisteria)",
  [COURSE_COLORS[4]]: "var(--course-reed)",
  [COURSE_COLORS[5]]: "var(--course-water)",
};

// Previously assigned palette colors retain their hue. Custom course colors pass through.
const previousPigments: Record<string, number> = {
  "#758bad": 0, "#789b91": 1, "#ac869f": 2, "#9188ac": 3, "#a39376": 4, "#759aa6": 5,
  "#2563a6": 0, "#247a57": 1, "#925b82": 2, "#6d589b": 3, "#887036": 4, "#2b7a84": 5,
  "#4a6fa5": 0, "#3f735e": 1, "#c45b3e": 2, "#7b5e8a": 3, "#b37d2b": 4, "#367580": 5,
  "#529aff": 0, "#3d6e9e": 0, "#ff985e": 2, "#b4552d": 2,
  "#2dc8bc": 5, "#2f7f7a": 5, "#e2ac3e": 4, "#8f6b1d": 4,
  "#c982dc": 3, "#8a4f7d": 3, "#8bbe58": 1, "#5c7a2e": 1,
  "#ef7094": 2, "#a6435a": 2, "#7a84c9": 0, "#55697f": 0,
  "#e8a078": 4, "#9a5b34": 4, "#9e85de": 3, "#6b5a8e": 3,
  "#4dbb83": 1, "#3f7f55": 1, "#969faa": 5, "#776a5f": 5,
};

export function coursePigment(color?: string | null) {
  if (!color) return "var(--line-strong)";
  return COURSE_COLORS[previousPigments[color.toLowerCase()]] ?? color;
}

export function courseSurface(pigment: string) {
  return courseSurfaces[pigment.toUpperCase()] ?? `color-mix(in srgb, ${pigment} 16%, var(--bg))`;
}

export function pickCourseColor(index: number): string {
  return COURSE_COLORS[((index % COURSE_COLORS.length) + COURSE_COLORS.length) % COURSE_COLORS.length];
}
