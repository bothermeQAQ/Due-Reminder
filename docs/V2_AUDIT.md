# V2 Engineering Audit

_Started 2026-11-27, against commit `8301d6a` (V1 + first redesign). Scope: all source code (≈12.9k lines in `src/`), git history (17 commits), schema, API contracts, adapters, auth, scheduler/worker, tests (114 unit/integration + 12 E2E), docs, and every page as rendered in a real browser (desktop + mobile screenshots in `docs/screenshots/` from V1.5)._

Passing tests were not taken as evidence of correctness. Each finding below was confirmed by reading code, reading upstream source (Canvas), or running the app.

Severity: **Critical** (wrong deadlines / data loss / security), **High** (misleading the user or broken real-world behaviour), **Medium** (degraded UX or reliability), **Low** (maintainability, polish).

Status: **Fixed**, **Partly fixed**, **Open (needs owner action)**, **Open (documented limitation)**. The verification column says how the fix was checked.

## 1. Deadline accuracy

| # | Finding | Sev | Evidence | Fix | Status / verification |
|---|---|---|---|---|---|
| A1 | **Canvas 11:59 PM assignments lose their time.** Canvas sets `all_day = (due_at.strftime("%H:%M") == "23:59")` and its ICS feed then emits `DTSTART;VALUE=DATE`. So in a *real* feed almost every assignment arrives date-only, and we displayed "time not stated". The synthetic fixture used explicit times, so tests never caught it. | Critical | `canvas-lms/app/models/abstract_assignment.rb` `all_day_interpretation` (read 2026-11-27) | Canvas assignment date-only events are interpreted as **11:59 PM in the course's timezone** (term timezone, falling back to the user's), shown with a time, and flagged in the evidence. Generic `.ics` all-day events keep all-day semantics. | Fixed — unit test with a real-format `VALUE=DATE` assignment |
| A2 | Date-only items are anchored to the **user's** timezone even when the course is elsewhere (student travelling, or an out-of-state school). | High | `canvas-ics.ts timeToDateTime` | All-day Canvas assignments resolve in the term/course timezone; display converts to the user's timezone | Fixed — unit test (user in Asia/Shanghai, course in PT) |
| A3 | "Overdue" counts every past, unsubmitted item regardless of age. A mid-term import of a course website marks all past assignments overdue (seen live: 9 "overdue" DSC 190 items that were long submitted). | High | Dashboard screenshot, `isOverdue()` | "Overdue" = past due within the last 14 days, or with an open late window. Older items with unknown submission go to a collapsed **Past** group, and are never alerted | Fixed — unit + E2E |
| A4 | "Submitted" (from Canvas/Gradescope) vs "done" (your checkbox) look alike: the checkbox stays empty for submitted items while the title is struck through | Medium | TaskRow screenshot | Distinct states: ✓ Done by you / "Submitted" label from the source; both count as complete | Fixed — visual review |
| A5 | "next Friday" is ambiguous; we choose the following week's Friday and warn | Low | `dates.ts` | Kept, documented; review shows the warning | Documented |

## 2. Misleading UI / fake state

| # | Finding | Sev | Evidence | Fix | Status |
|---|---|---|---|---|---|
| B1 | **"Deadline change alerts" and "New task alerts" toggles are saved but never read.** Notifications were sent regardless. | High | `grep changeAlerts src/server` → only the settings service | Engine notifications honour both settings and per-course mute | Fixed — integration test |
| B2 | Course "hidden" flag is stored but never used | Medium | grep | Repurposed as **Archive course**: archived courses leave Today/Upcoming/Calendar, reminders stop | Fixed — integration test |
| B3 | "Allow AI processing of Gmail content" toggle has no effect: Gmail sync never calls AI | Medium | `services/integrations.ts syncGmail` | Toggle removed; docs state that Gmail content is parsed locally only | Fixed |
| B4 | Muted courses still produced change / new-task notifications | Medium | `ingest.ts` | Covered by B1 fix | Fixed |
| B5 | Gradescope sources show a generic check icon; "Connected" was shown for import-only sources in V1 | Low | screenshots | Already changed to "Import only"; redesign uses plain-language statuses | Fixed |

## 3. Data integrity / data-loss risks

| # | Finding | Sev | Fix | Status |
|---|---|---|---|---|
| C1 | **Disconnect dialog uses two `confirm()` prompts where "OK" means *delete my tasks*.** Easy to delete data by accident. | High | Explicit dialog: "Keep my tasks" (default) vs "Delete tasks only from this source" | Fixed — E2E |
| C2 | Deleting a task (and bulk actions) cannot be undone | Medium | Undo for complete / delete / bulk actions (restore endpoint) | Fixed — integration + E2E |
| C3 | **Re-queue spam:** items the user rejected in review (Canvas syllabus, web pages before the first review, announcements) are re-queued into a new review batch on every sync, because de-duplication only looked at *pending* batches | High | Rejected/discarded items are remembered per source + content; they come back only if the content changes | Fixed — integration test |
| C4 | If the first web-source review batch is discarded, the source stays "unreviewed" forever and keeps creating batches | Medium | Covered by C3; discarding also marks the source reviewed | Fixed |
| C5 | No backup story for the local database | Medium | `npm run backup` (pg_dump to `.data/backups/`), documented restore | Fixed |
| C6 | Soft-deleted tombstones are never purged | Low | Kept intentionally (they prevent re-import); documented | Documented |

## 4. Reliability (sync & reminders)

| # | Finding | Sev | Fix | Status |
|---|---|---|---|---|
| D1 | Local "reliability" depends on a terminal process: `npm run local` dies with the terminal or a logout; nothing runs while the Mac sleeps or is off | High | Documented scenario matrix (REMINDERS.md); optional macOS LaunchAgent script to keep the local server running across logins; deployment plan for 24/7 | Partly fixed (cloud deploy deferred by owner) |
| D2 | Web Push was never tested with a real push service | High | Tested with Chrome + FCM through Playwright (subscription → server send → service worker → notification) | See REMINDERS.md |
| D3 | Retry backoff for failed deliveries is measured from creation time, not the last attempt | Low | Tracks the last attempt time | Fixed |
| D4 | Changing the sync interval doesn't reschedule existing `next_sync_at` | Low | Reschedules on change | Fixed |
| D5 | The concurrency test ran on PGlite (one connection), so "concurrent ticks" was not really concurrent | Medium | Added a real-Postgres concurrency test (two pools, parallel ticks) | Fixed |

## 5. Security & privacy

| # | Finding | Sev | Fix | Status |
|---|---|---|---|---|
| E1 | No Content-Security-Policy | Medium | CSP (self-only scripts/connect, no framing, no objects); `unsafe-inline` for scripts remains because Next.js injects inline bootstrap scripts without a nonce setup | Fixed (with noted limitation) |
| E2 | No password reset / account recovery | High | Email-token reset (1-hour, single-use, hashed), sessions revoked on reset | Fixed — integration test via SMTP |
| E3 | Gmail default filter included `.edu` + keyword matching, which can pull unrelated personal mail from any .edu sender | Medium | Keyword matching is off by default; only platform senders and the user's course codes match | Fixed |
| E4 | `/api/samples/*` generates PDFs without rate limiting (CPU) | Low | Rate-limited per IP | Fixed |
| E5 | Secondary text colour `#94a3b8` on white has 2.6:1 contrast (fails WCAG AA) and is used for metadata everywhere | Medium | New palette; every text token ≥ 4.5:1 (checked with a contrast script) | Fixed |
| E6 | Modals/drawers don't trap or restore focus | Medium | Focus trap + restore in Sheet/Dialog | Fixed |

## 6. UX / information architecture

| # | Finding | Sev | Fix |
|---|---|---|---|
| F1 | The home page is an analytics dashboard (5 stat tiles + many cards) instead of "what do I do next" | High | New **Today** view: one prioritised list; stats become inline counts |
| F2 | Mobile month calendar scrolls horizontally | High | Mobile month = compact grid with dots + selected-day agenda (no horizontal scroll) |
| F3 | No keyboard navigation, command palette, bulk actions, inline edit, undo | High | Implemented (see V2 status) |
| F4 | No onboarding; new users land on an empty dashboard | High | Guided onboarding (school/term/timezone → courses → Canvas → Gmail → syllabus → review → reminders) |
| F5 | No course-specific views or per-course reminder settings | Medium | Course pages with tasks, colour, archive, mute and reminder override |
| F6 | Integration page reads like developer documentation | Medium | Plain-language states and in-app UCSD-specific guides |
| F7 | Landing page uses a generic SaaS template (gradient hero, three-column feature cards) | Medium | Rewritten around real screenshots and honest limitations |
| F8 | No calendar export | Medium | Private ICS subscription URL + `.ics` download |
| F9 | Generic visual identity (indigo gradient logo, shadowed cards everywhere) | High | New design system — see DESIGN_SYSTEM.md |

## 7. Maintainability

| # | Finding | Sev | Fix |
|---|---|---|---|
| G1 | "Done / overdue / exam" rules are implemented three times (server tasks service, dashboard service, client helpers) | Medium | One shared pure module `src/lib/task-rules.ts` used by server and client |
| G2 | `PATCH /api/settings` does dynamic imports to re-read the user | Low | Service returns fresh settings |
| G3 | Dockerfile never built | Medium | Built and smoke-tested locally if Docker is available (see V2_STATUS) |

## 8. Verification honesty (what was only mock-tested at V1)

| Area | V1 evidence | Real-world status before V2 |
|---|---|---|
| Canvas ICS | Synthetic fixture + public non-Canvas feed | **Format bug A1 would have shown on the first real feed** |
| Canvas REST | Mock server | Never called with a token |
| Gmail | Mock Google server | Never authorized |
| Gradescope page | Fixture modelled on an open-source parser | Never checked against a real saved page |
| Web Push | Implemented only | Never delivered |
| Syllabus | Generated sample PDFs | Never run on a real syllabus |

The results of the real-data validation done in V2 are in [V2_STATUS.md](V2_STATUS.md) and [REAL_ACCOUNT_SETUP.md](REAL_ACCOUNT_SETUP.md).
