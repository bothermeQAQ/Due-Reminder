# Design System (V2)

_The visual and interaction language of Due Reminder. Derived from [DESIGN_RESEARCH.md](DESIGN_RESEARCH.md). Tokens live in `src/app/globals.css`; primitives live in `src/components/ui/`. If this document and the code disagree, the code is wrong._

## 1. Product stance

Due Reminder is a **planner, not a dashboard**. Every screen answers one of these, in this order:

1. What is overdue and still worth doing?
2. What is due today?
3. What comes next, this week?
4. Which exams are coming?
5. What changed (moved deadlines, cancellations, conflicts)?
6. What needs me (review items, broken connections)?
7. Is my data current (last successful sync)?

Numbers appear only as inline counts next to the thing they count. There are no KPI tiles, charts or greetings.

## 2. Brand

- **Name and voice.** "Due Reminder". The voice is plain, specific and calm, like a careful TA: "Canvas synced 4 min ago", "Moved from Fri Dec 4", "Needs you to sign in again". No exclamation marks, no "Oops", no "AI-powered".
- **Mark: the margin rule.** A page outline (ink) with a green vertical margin rule and one short ink stroke: a note written in the margin of a syllabus. It is drawn in SVG (`Logo` in `src/components/ui/Logo.tsx`, `src/app/icon.svg`), works at 16 px, and has no gradient.
- **Wordmark.** "Due Reminder" set in Source Serif 4, 600, optical sizing on.

## 3. Colour

One neutral ramp (warm "paper" greys), one accent, three status hues. Colour always means something.

| Token | Light | Dark | Use |
|---|---|---|---|
| `canvas` (`--bg`) | `#FBFAF7` | `#161513` | Page background |
| `sidebar` | `#F3F1EC` | `#1B1A17` | Sidebar, mobile tab bar |
| `surface` | `#FFFFFF` | `#22211E` | Things that float: menus, palette, inspector, dialogs, inputs |
| `subtle` | `#F4F2ED` | `#2A2925` | Hover, selected row, quiet fills |
| `line` / `line-strong` | `#E6E2DA` / `#CFC9BE` | `#32302C` / `#4A4740` | Hairlines / control borders |
| `ink` | `#1C1B19` | `#EDEAE4` | Primary text |
| `ink-2` | `#514D47` | `#B9B3A9` | Secondary text |
| `ink-3` | `#6B665F` | `#9A9489` | Tertiary text, metadata (still ≥ 4.8:1) |
| `accent` | `#17654D` | `#5CC49C` | Primary button, focus ring, completion, brand rule |
| `accent-text` / `accent-soft` | `#15604A` / `#E5F0EA` | `#6FCFA8` / `#1B3128` | Links, selected nav item |
| `danger` (+soft) | `#B42318` | `#F2876F` | Overdue, destructive actions, errors |
| `warn` (+soft) | `#A14A06` | `#F0A54A` | Due within 48 h, "needs attention" |
| `exam` (+soft) | `#32519B` | `#98B2EC` | Exams and quizzes with a start time |

Rules:

- **No purple or indigo** anywhere in the chrome. No gradients. No coloured icon tiles.
- **Contrast is checked, not eyeballed.** `npx tsx scripts/check-contrast.ts` verifies every text token on every surface in both themes (≥ 4.5:1). All 68 pairs pass.
- **Course colours** (`src/lib/course-colors.ts`) are twelve muted mid-tones used *only* as a 8 px dot or a 3 px calendar edge, never as text or fills. Status hues are kept out of the course palette's lightness range so a course can never look "overdue".
- Tailwind's default palette is disabled (`--color-*: initial`), so only these tokens exist as utilities.

### Dark mode

Designed, not inverted (Apple HIG): the base is dimmer than floating surfaces, hues are lifted for contrast, shadows become a 1 px light edge plus a deep shadow. The default is **System**; Settings → Appearance and the palette offer Light / Dark / System, stored per device (`localStorage["dr-theme"]`). An inline script applies the choice before first paint, so there is no flash. Without JavaScript the system setting still applies (pure CSS media query).

## 4. Typography

| Style | Font | Size / line | Weight | Use |
|---|---|---|---|---|
| Display | Source Serif 4 | 40/46 (28/34 mobile) | 600 | Landing headline only |
| Title | Source Serif 4 | 26/32 (24/30 mobile) | 600 | One per page ("Today", "DSC 190") |
| Section | system UI | 13/18 | 600, `ink` | List group headings ("Tomorrow", "Week 10 · Dec 7 – 13") |
| Body | system UI | 14/20 (15/22 mobile) | 400/500 | Rows, forms |
| Small | system UI | 13/18 | 400 | Secondary lines |
| Meta | system UI | 12/16 | 400–500 | Timestamps, counts |

- The serif carries the academic voice; it is used for page titles, the wordmark and empty-state sentences only.
- UI text uses the platform font (SF Pro on Apple, Segoe UI on Windows) so it feels native and loads instantly.
- All dates, times and counts use tabular figures (`.tnum`).
- No uppercase tracking-wide labels; section headings are sentence case.
- Source Serif 4 is self-hosted from the `@fontsource-variable/source-serif-4` package (no font CDN; CSP `font-src 'self'`).

## 5. Space, shape, elevation

- 4 px grid. Page gutters 16 px (mobile), 32 px (desktop). Content column max 760 px for lists, 1120 px for the calendar.
- Rows: 40 px desktop, 52 px mobile (≥ 44 px touch target, NN/g).
- Radius: 6 px controls, 10 px floating panels, full circles only for check marks and dots.
- **Elevation is reserved for floating layers.** Lists, sections and settings groups are separated by hairlines and whitespace, never by shadowed cards.

## 6. Components (`src/components/ui`)

| Component | Notes |
|---|---|
| `Button` | `primary` (accent fill), `secondary` (hairline border), `ghost`, `danger`; `sm` 28 px, `md` 32 px (40 px on touch). One primary per view. |
| `IconButton` | 28/32 px, always has `aria-label` and a tooltip title. |
| `Input`, `Textarea`, `Select` | `surface` fill, `line-strong` border, accent focus ring; labels above, hints below. |
| `Switch`, `Checkbox`, `Segmented` | Native inputs underneath for accessibility. |
| `CheckCircle` | The task checkbox: hollow ring → filled accent with a check (you) or a ring with an inner tick and the word "Submitted" (platform). |
| `Dialog` | Modal with focus trap, `Esc` to close, focus restored to the opener. Used for destructive confirmations with explicit button text ("Keep my tasks" / "Delete 12 tasks"). |
| `Sheet` | Right-side inspector on desktop, bottom sheet on mobile; same focus rules. |
| `Menu` | Popover menu, arrow-key navigation. |
| `Toast` | Bottom-centre, one line, optional **Undo** action (complete, delete, bulk actions). |
| `Kbd` | Shortcut hints in menus and the palette. |
| `Empty` | A single serif sentence and, if useful, one action. No illustrations. |

## 7. Patterns

- **Task row.** `[check] Title` + one quiet meta line (`● DSC 190 · Homework · Canvas`). Right column: the time (`11:59 PM`) or relative day. Exceptions add one word in colour in the meta line: `Overdue 2d`, `Moved from Fri Dec 4`, `Late until Sun`, `Conflict`, `Exam 7–9 PM`. Hover/focus reveals actions (edit date, open source, more).
- **Grouping.** Today: Overdue → Today → Next 7 days (by day) → Exams margin. Upcoming: by academic week ("Week 10 · Dec 7 – 13", "Finals week"). All tasks: by course, status or date.
- **Inspector.** Selecting a task opens the inspector (desktop: right panel; mobile: full sheet). Everything editable inline: title, due, late deadline, course, type, reminders. Sources show the exact evidence text and where it came from.
- **Quick add.** One line, natural language: `HW 5 dsc190 fri 11:59pm`. While typing, a line under the input shows what was understood (`Fri Nov 27, 11:59 PM · DSC 190 · Homework`). Enter saves.
- **Command palette (⌘K / Ctrl K).** Search tasks and courses, go to any page, run actions (add task, sync now, switch theme). Every action shows its shortcut.
- **Keyboard.** `j/k` or arrows move, `x` complete, `Enter` open, `e` edit date, `⌫` delete (with undo), `n` new task, `/` search, `g t / g u / g c` go to Today / Upcoming / Calendar, `?` shortcut list. Selection: `Shift`-click or `Shift`+arrows; bulk bar appears.
- **Calendar.** Month (desktop: grid with up to 3 items per day + "+2"; exams in exam blue, overdue in red; today has an accent number; mobile: compact grid with ≤ 3 dots per day and the selected day's agenda below, no horizontal scrolling), Week (7 columns of due items, not an hour grid; exams with time ranges), Agenda (list by day).
- **Integration states**, always in words: `Working · synced 4 min ago`, `Couldn't sync · last worked 2 days ago`, `Needs you to sign in again`, `Needs school approval`, `Import only`, `Not available for students`.
- **Destructive actions** are never `confirm()`. They name what will happen and default to the safe option.

## 8. Motion

Short and functional: 140–200 ms fades and 4–16 px slides for popovers and sheets; a 220 ms scale on the check mark. All motion is disabled under `prefers-reduced-motion`.

## 9. Accessibility checklist

- Text contrast ≥ 4.5:1 (script-checked), focus ring visible on every control, `:focus-visible` only.
- Every icon-only control has an accessible name.
- Dialogs and sheets trap and restore focus; `Esc` closes.
- Lists are real lists; the task check is a `button` with `aria-pressed` and a label ("Mark Homework 5 done").
- Touch targets ≥ 44 px on mobile; no hover-only actions on touch devices (actions move into the row's menu and the inspector).
- No information by colour alone: overdue / exam / moved always also has a word.

## 10. What we deliberately don't do

KPI tiles, charts, streaks, greetings, gradients, glass, coloured icon squares, badges on every row, uppercase section labels with icons, three-column feature grids, stock illustrations, fake testimonials or logos, and a single purple accent.
