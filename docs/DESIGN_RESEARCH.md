# Design Research (V2)

_Research done 2026-11-27, before any V2 frontend code was written. Products were examined through their public product pages and official screenshots (in a real browser), official design documentation, and first-party design write-ups. No assets or layouts were copied. The goal was to understand why these products feel professional and to derive principles for Due Reminder's own language._

## 1. Sources

| Source | What was examined |
|---|---|
| Linear — [How we redesigned the Linear UI (part II)](https://linear.app/now/how-we-redesigned-the-linear-ui), [A calmer interface for a product in motion](https://linear.app/now/behind-the-latest-design-refresh), [linear.app](https://linear.app) product shots | Theme generation, neutrals, sidebar treatment, separators, density, typography |
| Things 3 — [culturedcode.com/things](https://culturedcode.com/things/), [features](https://culturedcode.com/things/features/), [MacStories review](https://www.macstories.net/reviews/things-3-beauty-and-delight-in-a-task-manager/) | Today / This Evening / Upcoming information architecture, calm list design, inline insertion |
| Todoist — [todoist.com](https://www.todoist.com/) product shot, [Upcoming view](https://www.todoist.com/inspiration/todoist-upcoming-view), [MacStories: Todoist 10 intelligent input](https://www.macstories.net/reviews/todoist-10-brings-intelligent-input-themes-and-new-gestures/) | Today list, Upcoming (day dots, reschedule), natural-language quick add with live highlighting |
| Notion Calendar — [notion.com/product/calendar](https://www.notion.com/product/calendar) product shots | Mini month + week grid, today marker, event density, desktop/phone split |
| Apple HIG — [Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode) (read in a browser) | Semantic colors, base vs. elevated surfaces, ≥ 4.5:1 (aim 7:1 for small text), respect the system appearance |
| Stripe — [Designing accessible color systems](https://stripe.com/blog/accessible-color-systems) | Perceptual color scales; contrast as a property of the step, not the hue |
| Vercel — [Geist](https://vercel.com/geist/introduction), [colors](https://vercel.com/geist/colors), [typography](https://vercel.com/geist/typography) | Role-based color scales, gray-first UI, named type styles at 13–14 px |
| Superhuman — [How to build a remarkable command palette](https://blog.superhuman.com/how-to-build-a-remarkable-command-palette/), [Shortcuts and Cmd+K](https://help.superhuman.com/article/478-superhuman-command) | Keyboard-first speed; the palette teaches shortcuts |
| NN/g — [Touch target size](https://www.nngroup.com/articles/touch-target-size/) | ≥ 1 cm × 1 cm touch targets; size first, then spacing; avoid dot-only targets |
| Mobile calendar patterns — [Mantine MobileMonthView](https://mantine.dev/schedule/mobile-month-view), [SAP Fiori calendar](https://www.sap.com/design-system/fiori-design-ios/v25-11/components/calendar/usage), [Ubuntu calendar journeys](https://ubuntu.com/blog/app-patterns-applied-calendar-key-journeys) | Month grid with markers + selected-day list; today vs selected; ≤ 3 dots per day |
| "AI look" analyses — [925 Studios: AI slop tells](https://www.925studios.co/blog/ai-slop-design-tells), [Why AI websites have purple gradients](https://honello.com/blog/why-ai-websites-have-purple-gradients), [Rottoways: 8 tells](https://rottoways.com/blog/ai-generated-website-looks-generic), [Why my AI-generated UI looked generic](https://alexlavaee.me/blog/lessons-learned-designing-with-ai/) | Recurring patterns that read as generated |
| UI density — [Linear write-ups](https://linear.app/now/behind-the-latest-design-refresh), [Matt Strom: UI density](https://buttondown.com/mattstrom/archive/ui-density) | Density through alignment rather than padding; a +30% padding change was rejected by long-time users |

(The agency blogs in the "AI look" row are opinion pieces. They are used only for the list of recognisable patterns, which they largely agree on.)

## 2. What the mature products have in common

1. **Neutral first, color with meaning.** Linear derives every theme from a base, an accent and a contrast value, and in 2026 moved to "a warmer gray … less saturated". Geist uses gray for nearly everything and reserves hues for state. Things and Todoist each have one brand color, used sparingly (selection, checkmarks, the add button).
2. **Structure is felt, not seen.** Linear softened separators that had "quietly proliferated" and dimmed the sidebar so content wins. Things uses whitespace and bold list headings, not boxes. None of these products wraps every region in a shadowed card.
3. **The list is the interface.** Things' Today, Todoist's Today/Upcoming and Linear's issue lists are dense rows (~32–44 px) with hairlines or no separators. Metadata sits on the same line in a quieter tone. Actions appear on hover or through the keyboard.
4. **Hierarchy through weight and tone, not size.** Small type (13–15 px) carries the UI. A single larger title anchors the page. Secondary text is a tone (gray step) rather than a smaller size.
5. **Time-based IA.** Things splits Today and This Evening, and Upcoming groups by day, then week, then month. Todoist shows a day dot so free days are visible. Calendars pair a compact month with an agenda.
6. **Speed affordances are invisible until needed.** ⌘K palettes double as shortcut training (Superhuman). Quick add parses natural language and highlights what it understood (Todoist).
7. **Dark mode is designed, not inverted.** Apple: dimmer base, brighter elevated surfaces, semantic colors, contrast ≥ 4.5:1 (aim for 7:1 on small text), and respect the system setting.
8. **Restraint is the brand.** Linear: "If most people don't immediately notice what changed, that's probably a good sign." Identity comes from a few consistent decisions (type, one hue, tone of voice), not decoration.

## 3. Why V1/V1.5 Due Reminder looked AI-generated

Measured against the patterns above, these were the specific decisions that gave it away:

| Decision in V1.5 | Why it reads as generated |
|---|---|
| Indigo `#4f46e5` primary + indigo→violet gradient logo with a checkmark | The default Tailwind/shadcn accent; "purple gradient + check" is the most common generated logo |
| Inter everywhere, uppercase tracking-wide section labels ("COMING UP", "EXAMS") with an icon before each | Default stack; icon + uppercase label on every block is a template tell |
| Five equal stat tiles (Due today / Next 7 days / Overdue / Exams / To review) with tinted icon squares | Analytics-dashboard pattern; numbers the user can't act on; low information per pixel |
| Every region a white rounded-xl card with shadow + ring | "Perfectly organized cards" with no hierarchy between them |
| Greeting heading ("Working late, there") | Generic SaaS greeting; wastes the most valuable line on the page |
| Gradient hero + three-column feature card grid on the landing page; gradient sign-in panel | Canonical AI landing-page template |
| Badges for everything (type, date status, source count, "Demo sample") | Visual noise; chips used as decoration |
| Course color as a full-height vertical bar on every row + colored course code text | Rainbow noise once a student has 5–6 courses |
| Secondary text `#94a3b8` | Low contrast (2.6:1), the "washed-out AI gray" |

## 4. Principles adopted for Due Reminder

1. **"What's next?" first.** The home screen answers what is due, what changed and what needs action, as one prioritised list. No metrics tiles.
2. **Paper and ink.** A warm, paper-like neutral canvas with near-black ink text. Academic material (syllabi, planners) is the visual reference, not dashboards.
3. **One signature hue: ink green.** Used for the brand mark, the primary action, focus and *completion*. Red is reserved for overdue, amber for "due soon", blue for exams. No purple or indigo in the chrome.
4. **Hairlines, not cards.** Rows are separated by 1 px warm hairlines. Surfaces appear only for things that float (menus, palette, inspector, dialogs). Shadows appear only on floating layers.
5. **Type does the hierarchy.** A serif (Source Serif 4) for page titles and the wordmark gives the academic voice. The system UI font (SF Pro / Segoe UI) at 13–15 px carries the interface. Tabular figures are used for every time.
6. **Academic time model.** Group by academic week ("Week 10 · Nov 30 – Dec 6"). Show finals week, the late window, and "Week 5, day TBD" as first-class concepts rather than errors.
7. **Quiet metadata, loud exceptions.** Course, type and source sit in one quiet line. Only exceptions get color: overdue, changed, conflict, exam.
8. **Keyboard and touch both first-class.** ⌘K palette, `j/k`, `x`, `e`, `⌫`, Undo. On phones: 44 px rows, bottom tabs, sheets instead of hover, and a month grid with a day agenda instead of horizontal scrolling.
9. **Honest states.** Integration status in plain words ("Working, synced 4 min ago", "Needs you to sign in again", "Needs school approval", "Import only"). Never a green badge without a working connection.
10. **System appearance by default.** Apple advises respecting the system appearance; the owner also asked for a manual switch. Default is **System**, with an override in Settings stored per device.

## 5. Patterns rejected for Due Reminder

- **KPI tiles and charts** (Motion/analytics style): students need next actions, not totals.
- **Time-blocking / auto-scheduling** (Sunsama, Motion, Amie): deadlines are points in time, not blocks to plan. A full hour grid clusters everything at 11:59 PM. The week view is therefore columns of due items, not an hourly grid. Exams with real times still show their time range.
- **Gamification and streaks** (Todoist Karma): noise for this use case.
- **Glassmorphism, gradients, colored icon tiles**: decorative and low-contrast.
- **Fully dark-only aesthetic** (Linear marketing): a planner is used in daylight. Both themes are first-class.

## 6. Final direction

**"The syllabus margin."** Due Reminder should feel like a carefully kept academic planner: warm paper, ink text, a serif title on each page, and a single green mark for "done". Lists are dense and aligned, exceptions are marked in the margin (changed, late window, conflict), and the calendar reads like a printed term schedule. The details are specified in [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).
