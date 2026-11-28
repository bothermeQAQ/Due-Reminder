/**
 * Course marker colours. Muted, mid-tone hues that read as small dots/labels on both the light paper
 * background and the dark background, and that never compete with the status colours (overdue red,
 * due-soon amber, exam blue) or the ink-green accent. Text never uses these colours directly.
 */
export const COURSE_COLORS = [
  "#3D6E9E", // steel blue
  "#B4552D", // rust
  "#2F7F7A", // teal
  "#8F6B1D", // ochre
  "#8A4F7D", // plum
  "#5C7A2E", // olive
  "#A6435A", // raspberry
  "#55697F", // slate
  "#9A5B34", // copper
  "#6B5A8E", // dusk
  "#3F7F55", // fern
  "#776A5F", // warm grey
] as const;

/** V1 palette → V2 palette (existing courses keep their relative identity). */
export const LEGACY_COLOR_MAP: Record<string, string> = {
  "#2563eb": COURSE_COLORS[0],
  "#16a34a": COURSE_COLORS[10],
  "#dc2626": COURSE_COLORS[6],
  "#9333ea": COURSE_COLORS[4],
  "#ea580c": COURSE_COLORS[1],
  "#0891b2": COURSE_COLORS[2],
  "#c026d3": COURSE_COLORS[9],
  "#65a30d": COURSE_COLORS[5],
  "#db2777": COURSE_COLORS[6],
  "#0d9488": COURSE_COLORS[2],
  "#4f46e5": COURSE_COLORS[7],
  "#ca8a04": COURSE_COLORS[3],
};

export function pickCourseColor(index: number): string {
  return COURSE_COLORS[((index % COURSE_COLORS.length) + COURSE_COLORS.length) % COURSE_COLORS.length];
}
