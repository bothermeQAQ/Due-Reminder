# Due Reminder design system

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

- **Name and voice.** "Due Reminder". The voice is plain, specific and calm, like a classmate who keeps good notes: "Canvas synced 4 min ago", "Deadline moved Tue, Dec 1 → Wed, Dec 2", "Needs you to sign in again". No exclamation marks, no "Oops", no "AI-powered", no promises that nothing will ever be missed.
- **Mark.** Three roots share a trunk and open into an aqua canopy with a pink bud. The landing diagram connects the roots to Canvas, GitHub and a syllabus scan. The favicon and install icons retain the tree silhouette. See the [size proof](brand/identity.svg) and [production assets](../public/brand).
- **Wordmark.** Due Reminder in DM Sans 650 with −0.035em tracking. Light and dark SVG lockups include outlined lettering.

## 3. Colour

Pantone’s 2027 Aqua Splash inspired the aqua hues. The screen palette pairs these custom colors with blossom pink on white. Course colors appear as small dots and translucent event backgrounds. The four agenda destinations each have a custom glyph with a tinted selected state.

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#FFFFFF` | `#191B22` | Canvas |
| `bg-sidebar` | `#F4F9FA` | `#202731` | Navigation |
| `ink` | `#282A38` | `#F0F1F7` | Primary text |
| `brand-ink` | `#965D7F` | `#EFB8D4` | Hero highlight |
| `accent` | `#386A78` | `#A5DDE0` | Active controls |
| `accent-text` | `#356675` | `#A2D9DE` | Links and approaching deadlines |
| `action-wash` | `#B2E4E5` | `#A5DDE0` | Primary button fill |
| `exam` | `#6C5688` | `#D2BEE9` | Exams |
| `danger` | `#943E58` | `#F5A9B8` | Overdue tasks and destructive actions |
| `warn` | `#895274` | `#EDBAD7` | Changed dates and review |
| `leaf` | `#3E6D6C` | `#ADDBD0` | Completion and sync |

Mist blue, sea glass, blossom pink, wisteria, tea rose and aqua identify courses. Older palette values map to the corresponding hue on display. Custom course colors retain their saved values.

### Appearance

Light is the default. Settings and the command palette offer Light, Dark and Match system, stored per device under `localStorage["dr-theme"]`. An inline script applies the choice before first paint.

## 4. Typography

One family: **DM Sans** (variable, self-hosted from `@fontsource-variable/dm-sans` through `next/font/local`, no font CDN). No serif, no italics for display.

| Style | Size / weight | Use |
|---|---|---|
| Landing headline | 34–54 px, 650, -0.035em | Hero only |
| Section headline | 26–40 px, 650, -0.03em | Landing sections |
| Page title | 28 px (32 px desktop), 600, -0.03em | One per page |
| Group heading | 13 px, 600 | "Overdue", "Wednesday · Dec 2" |
| Task title | 15 px, 500 | Task rows |
| Body / small / meta | 14 / 13 / 12 px | Text, secondary lines, metadata |

All dates, times and counts use tabular figures.

## 5. Space, shape, elevation

- Full-bleed app: 228 px sidebar on `bg-sidebar`, the main column on white, and a 270 px context rail (exams, changes, sources) from 1200 px. Below that the rail flows under the agenda, so nothing in it is lost on phones.
- Task rows have no cards around them: 10 px vertical padding (12 px on touch), a hairline between rows that starts after the check, and a rounded hover fill.
- Radius: 10 px controls, 12 px panels, full circles for checks and dots.
- Shadows only on floating layers (menus, palette, inspector, sheets) and on the landing preview.
- Pending imports use a single action with the item count. Source conflicts retain their decision prompt.

## 6. Components (`src/components/ui`)

| Component | Notes |
|---|---|
| `Button` | `primary` (iris fill), `secondary` (neutral fill, no border), `ghost`, `quiet`, `danger`; `sm` 28 px, `md` 32 px (44 px on touch). One primary per view. |
| `IconButton` | 28/32 px, always has `aria-label` and a tooltip title. |
| `Input`, `Textarea`, `Select` | `surface` fill, `line-strong` border, accent focus ring; labels above, hints below. |
| `Switch`, `Checkbox`, `Segmented` | Native inputs underneath for accessibility. |
| `CheckCircle` | The 20 px task check with a larger hit area: hollow ring → filled leaf green with a white check (you), or a green ring with an inner tick and the word "Submitted" (platform). |
| `Dialog` | Modal with focus trap, `Esc` to close, focus restored to the opener. Used for destructive confirmations with explicit button text ("Keep my tasks" / "Delete 12 tasks"). |
| `Sheet` | Right-side inspector on desktop, bottom sheet on mobile; same focus rules. |
| `Menu` | Popover menu, arrow-key navigation. |
| `Toast` | Bottom-centre, one line, optional **Undo** action (complete, delete, bulk actions). |
| `Kbd` | Shortcut hints in menus and the palette. |
| `Empty` | A short phrase and, if useful, one action. No illustrations. |

## 7. Patterns

- **Task row.** The title, deadline and course form the default row. On narrow screens the title uses the full width. Exam labels, submission states and uncertain dates appear when relevant. A changed deadline opens its history and evidence. The landing preview uses the same row and completion control.
- **Grouping.** Today: Overdue → Today → Next 7 days (by day) → Exams margin. Upcoming: by academic week ("Week 10 · Dec 7 – 13", "Finals week"). All tasks: by course, status or date.
- **Inspector.** Selecting a task opens the inspector (desktop: right panel; mobile: full sheet). Everything editable inline: title, due, late deadline, course, type, reminders. Sources show the exact evidence text and where it came from.
- **Quick add.** One line, natural language: `HW 5 dsc190 fri 11:59pm`. While typing, a line under the input shows what was understood (`Fri Nov 27, 11:59 PM · DSC 190 · Homework`). Enter saves.
- **Command palette (⌘K / Ctrl K).** Search tasks and courses, go to any page, run actions (add task, sync now, switch theme). Every action shows its shortcut.
- **Keyboard.** `j/k` or arrows move, `x` complete, `Enter` open, `e` edit date, `⌫` delete (with undo), `n` new task, `/` search, `g t / g u / g c` go to Today / Upcoming / Calendar, `?` shortcut list. Selection: `Shift`-click or `Shift`+arrows; bulk bar appears.
- **Calendar.** Month (desktop: grid with up to 3 items per day + "+2"; violet exams and rose overdue text; today has a filled date marker; mobile: compact grid with ≤ 3 dots per day and the selected day's agenda below, no horizontal scrolling), Week (7 columns of due items, not an hour grid; exams with time ranges), Agenda (list by day).
- **Integration states**, always in words: `Working · synced 4 min ago`, `Couldn't sync · last worked 2 days ago`, `Needs you to sign in again`, `Needs school approval`, `Import only`, `Not available for students`.
- **Destructive actions** are never `confirm()`. They name what will happen and default to the safe option.

## 8. Interface copy

Due Reminder is for capable university students. Screens speak through layout, labels and familiar controls. Default to no copy; every visible sentence has to earn its place.

- No helper text by default. A field, section or step gets a hint only when a student would otherwise get it wrong.
- Never explain an obvious interaction, and never repeat a title, label, button or placeholder in a description.
- No implementation details: servers, APIs, OAuth clients, encryption schemes, OCR, data sources, docs paths. The privacy policy is the place for how data is handled.
- No educational, motivational or reassuring filler, and no marketing inside the app. The landing page sells; the app works.
- Labels over sentences: "Search schools", "No results", "Nothing due today", "Saved". Empty states are a short phrase plus, at most, the one next action.
- Placeholders are not instructions or sample data. Use them only for a format a student can't guess (a quick-add line, a pasted table).
- Keep what a student needs: steps for an integration they can't infer (where Canvas hides the Calendar Feed link), requirements (password length, required columns, file limits), consent and privacy disclosures (AI processing, who can read a shared link), consequences of destructive or non-obvious actions, actionable errors, and meaningful loading states. Keep them to one short line.
- Optional detail goes behind progressive disclosure, such as a collapsed "Calendar key", never in the default view.
- When copy is removed, remove the container, card or padding that held it too. Don't fill the space with something else.
- Unnecessary interface copy is a product defect, reviewed like a bug, on iOS and web alike.

**The one exception: the first-run tour** (`src/components/app/Tour.tsx`, `ios/DueReminder/Features/TourView.swift`). It may teach, because everyday screens don't. It runs once on Today after setup, can be skipped at any step, and is replayed only from Settings. At most five steps, each a title and one short line (or one line per item where a step covers several), and only for things a student wouldn't guess. It asks for nothing and creates nothing. This doesn't loosen any rule above: no tips, coach marks, badges or hints anywhere else, and a feature that needs explaining on its own screen gets a better screen. Change both platforms together.

## 9. Motion

Short and functional: 140–200 ms fades and 4–16 px slides for popovers and sheets; a 220 ms scale on the check mark. All motion is disabled under `prefers-reduced-motion`.

## 10. Accessibility checklist

- Text contrast ≥ 4.5:1 (script-checked), focus ring visible on every control, `:focus-visible` only.
- Every icon-only control has an accessible name.
- Dialogs and sheets trap and restore focus; `Esc` closes.
- Lists are real lists; the task check is a `button` with `aria-pressed` and a label ("Mark Homework 5 done").
- Touch targets ≥ 44 px on mobile; no hover-only actions on touch devices (actions move into the row's menu and the inspector).
- No information by colour alone: overdue / exam / moved always also has a word.
