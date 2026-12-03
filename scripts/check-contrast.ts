/**
 * WCAG contrast check for the design tokens in src/app/globals.css (audit E5).
 * Every text token must reach 4.5:1 on every surface it is used on, in both themes.
 *   npx tsx scripts/check-contrast.ts
 */
import { readFileSync } from "node:fs";

function block(css: string, selector: string): Record<string, string> {
  const i = css.indexOf(selector);
  if (i < 0) throw new Error(`selector not found: ${selector}`);
  // The marker comment sits inside the token block: read from it to the block's closing brace.
  const body = css.slice(i, css.indexOf("}", i));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
}

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function ratio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const css = readFileSync("src/app/globals.css", "utf8");
const themes = { light: block(css, "/* light tokens */"), dark: block(css, "/* dark tokens */") };
const text = ["ink", "ink-2", "ink-3", "accent-text", "danger", "warn", "exam"];
const surfaces = ["bg", "bg-sidebar", "surface", "surface-2"];
const pairs: Array<[string, string, number]> = [
  ...text.flatMap((t) => surfaces.map((s) => [t, s, 4.5] as [string, string, number])),
  ...["ink", "ink-3", "exam", "danger"].flatMap(fg =>
    ["mist", "sage", "rose", "wisteria", "reed", "water"].map(hue => [fg, `course-${hue}`, 4.5] as [string, string, number])
  ),
  ["brand-ink", "bg", 4.5],
  ["action-ink", "action-wash", 4.5],
  ["action-ink", "action-hover", 4.5],
  ["metadata", "surface", 4.5],
  ["leaf", "leaf-soft", 4.5],
  ["leaf-ink", "leaf", 4.5],
  ["border-control", "surface-2", 3],
  ["accent-text", "bg", 3],
  ["ink", "button-hover", 4.5],
  ["ink-2", "warn-soft", 4.5],
  ["accent-ink", "accent-hover", 4.5],
  ["accent-ink", "accent", 4.5],
  ["accent-text", "accent-soft", 4.5],
  ["danger", "danger-soft", 4.5],
  ["warn", "warn-soft", 4.5],
  ["exam", "exam-soft", 4.5],
  ["line-strong", "bg", 1.4],
];
let failed = 0;
for (const [name, t] of Object.entries(themes)) {
  for (const [fg, bg, min] of pairs) {
    if (!t[fg] || !t[bg]) {
      console.log(`${name}: missing --${fg} or --${bg}`);
      failed++;
      continue;
    }
    const r = ratio(t[fg], t[bg]);
    const ok = r >= min;
    if (!ok) failed++;
    if (!ok || process.argv.includes("-v")) console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(5)} --${fg} on --${bg}: ${r.toFixed(2)} (min ${min})`);
  }
}
console.log(failed ? `${failed} pair(s) below the minimum` : "All token pairs pass.");
process.exit(failed ? 1 : 0);
