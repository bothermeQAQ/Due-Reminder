# Testing

## How to run

On a Mac with PostgreSQL's binaries, one script builds the app, starts it with its own database and mail sink, and adds made-up accounts, calendar entries and class chats. It reads no value from `.env`:

```bash
scripts/local-review.sh start            # http://127.0.0.1:3107, accounts are printed
scripts/local-review.sh e2e              # desktop and mobile browser tests (--project=mobile for one)
scripts/local-review.sh ios iphone       # open the app signed in; ios ipad; WHO=classmate|banned|outsider|admin
scripts/local-review.sh ios-test iphone  # tap through chats and the calendar; then ios-test ipad
scripts/local-review.sh clean            # stop, delete the data and the simulators this script created (by recorded id)
```

By hand:

```bash
npm test               # Vitest: unit + integration (no external services needed)
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint (Next.js config)
scripts/check-ios-copy-for-ai.sh  # iOS Copy for AI against the same fixture as the web (swiftc, no simulator)

# 2.0 browser signup tests need SIGNUP_AUDIENCE=school, the default .edu policy
# and only the local SMTP sink as configured in SETUP.md. No real delivery service.
# Run npm run mail-sink in a separate terminal. E2E_MAIL_DIR defaults to .data/mail.
# The two projects create about 70 demo workspaces from one IP. Use a disposable local DB and local SMTP only.
# The higher demo allowance applies only to this local test process.
export E2E_BASE_URL=http://127.0.0.1:3000
export E2E_CHAT_DB_URL="$DATABASE_URL" # explicit loopback URL for the disposable dr_e2e database
npm run db:migrate
npm run build
DEMO_RATE_LIMIT_PER_HOUR=200 npm start -- -H 127.0.0.1 &
# Wait until the test server is ready, then run both desktop and mobile projects.
npm run test:e2e
# Reuse an already-installed Chromium instead of downloading one:
PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome-headless-shell npm run test:e2e
```

Integration tests run against an **in-process PostgreSQL (PGlite)** with the real migrations, a programmable **mock HTTP server** (Canvas API, Google OAuth and Gmail API, ICS feeds, web pages) and a **real SMTP server** (`smtp-server`). Tests run with `TZ=UTC`, so any accidental reliance on the machine's timezone fails.

## Results (2026-12-21, isolated local 2.0 build)

| Suite | Result |
|---|---|
| Vitest unit + integration | **61 files, 697 tests, all passing** |
| Playwright E2E | **96 passed**, 8 skipped: keyboard, window-resize and modifier-click flows on mobile, the narrow layout on desktop |
| `tsc --noEmit` | clean |
| ESLint | 0 errors, 10 existing navigation, download and ref warnings |
| Production build (`next build`) | succeeds |
| `npm audit` | 0 vulnerabilities |
| `npm run bench` (measured, rules only) | unchanged from before the calendar changes: 90% found, 95% precision, 0 invented times |
| Swift prompt comparison | 22 shared examples match, plus a separate 2,000-task run |
| iOS simulator, iOS 27.2 | 7 tap tests on iPhone 17 Pro and on iPad Pro 11-inch, and all 21 self-checks on iPhone |

Not verified here: a physical device, a live Canvas account, real email or push delivery.

## Coverage map

| Area | Tests |
|---|---|
| ICS parsing | `unit/canvas-ics.test.ts`: Canvas UIDs/URLs/course codes, all-day, overrides, exam events vs lectures, snapshot window, RRULE/EXDATE/RECURRENCE-ID, Windows TZID + VTIMEZONE, DST, invalid input |
| PDF parsing | `unit/syllabus.test.ts`: text PDF tables, page numbers, course/term detection, OCR of a scanned PDF, invalid PDF, pasted text with UCSD weeks |
| Email parsing | `unit/email.test.ts`: quoted history, Canvas *due date changed* / *created* templates, Gradescope receipts, forwarded mail reference date, HTML quotes, cancellation, send date never used as a deadline |
| Public website parsing | `integration/web.test.ts`: HTML schedule tables, hidden/script injection ignored, TBA exams, stable ids across changes, GitHub URL parsing |
| API authentication | `integration/canvas-api.test.ts` (401 → *Authorization required*), `integration/gmail.test.ts` (token refresh, `invalid_grant`, revoke), `integration/services.test.ts` (password hashing, login) |
| Normalisation / matching | `unit/matching.test.ts`, `integration/engine.test.ts` |
| Date parsing / timezones | `unit/syllabus.test.ts`, `unit/email.test.ts`, `unit/canvas-ics.test.ts`, `unit/gradescope.test.ts` |
| Recurrence | `unit/recurrence.test.ts`: weekly series in local wall time across DST, counts, holidays, numbering, stable keys |
| Semantic extraction (off) | `unit/semantic.test.ts`: availability, validation, chunking, orchestration with the test-only mock, identity and reconciliation with the rules, cache keys |
| Shared course sources | `integration/shared-sources.test.ts`: one fetch per window, privacy of private links, term rollover, queue and retries, identity across extractor versions on the DSC 190 and DSC 180A snapshots |
| Migrations | `integration/migration-upgrade.test.ts`: 0004 and later migrations, including 0011 class chats and 0012 sections, applied to a populated database |
| Class chats | `integration/class-chat.test.ts` (requests, review, isolation between schools, terms and rooms, posting, polling, blocks, reports, deletion and export), `integration/class-chat-staff.test.ts` (roles, moderator scope, bans, retention), `integration/class-chat-guard.test.ts` (revocation, conflicts, section boundaries), `integration/postgres-concurrency.test.ts` (racing requests, approvals and sends) |
| Chat browser flow | `e2e/chat.spec.ts` tests two signed-in sessions on desktop and mobile. Set `E2E_BASE_URL` to a loopback test app and `E2E_CHAT_DB_URL` to its disposable migrated loopback PostgreSQL database. Use a name such as `dr_e2e`. Set `E2E_CHAT_SHOTS` for screenshots. The test skips without an explicit database. |
| Chat recovery | `e2e/chat-unsent.spec.ts` (failed messages after a refresh, other accounts, removal, support links, term dates), `unit/chat-unsent.test.ts`, `unit/chat-policy.test.ts`, `ios/Checks/ReviewUI` (find row, rejoin, removal) |
| Loading and broken links | `e2e/recovery.spec.ts`: add a task by key and button from three pages, seven pages that fail and recover, malformed and missing ids, the 404 page, 320 and 390 px |
| Extraction accuracy | `npm run bench` on real course snapshots ([bench/README.md](../bench/README.md)) |
| Deduplication | `integration/engine.test.ts`, `integration/services.test.ts` (demo merge) |
| Deadline change detection | `integration/engine.test.ts`, `integration/gmail.test.ts`, `integration/canvas-api.test.ts` (announcement) |
| Conflict resolution | `integration/engine.test.ts`, `integration/services.test.ts` |
| Notification scheduling | `integration/notifications.test.ts`: windows, dedupe, done/submitted suppression, re-arm on change, overdue + late window, digest |
| Notification delivery | `integration/notifications.test.ts`: email over real SMTP, exactly once |
| User data isolation | `integration/services.test.ts`: read/update/delete across users, export contents |
| Error handling / API failure recovery | `integration/feed-outage.test.ts`, `integration/canvas-api.test.ts` (throttling retry, busy lease), `integration/web.test.ts` (redirect to private IP, size cap, unreachable host) |
| Security | `unit/safe-fetch.test.ts` (SSRF ranges, schemes, ports, credentials), `unit/semantic.test.ts` (injected and unsupported items dropped, mock refused in production) |
| Persistence | Every integration test runs on real Postgres semantics (PGlite + migrations) |
| Calendar events | `integration/calendar-events.test.ts`: lectures and meetings keep their start and end, unknown ends stay unknown, all-day entries, cancellations across re-syncs, identity by the entry's own id, a student's changes kept; cancellations with only an id (one meeting, later meetings, a whole series, an emailed file), unknown ids and same names left alone, and files with entries that can't be read |
| First-run tour | The browser suite covers every step on desktop and phone layouts, Back, Skip, Escape, focus and shortcuts, showing once, accounts without tasks or class chats, waiting while a task is typed, a layout change, leaving Today and replay from Settings. The iPhone and iPad tap tests cover every step, showing once, replay and Skip. The migration test keeps it from people already using the app. |
| Copy for AI | 46 unit tests cover scope, a date range across months and clock changes, events, exclusions, date-only entries, missing times, overnight exams, repeated DST hours, late deadlines, conflicts, redaction and large lists. Run scripts/check-ios-copy-for-ai.sh to compare Swift output with tests/fixtures/copy-for-ai.json. Regenerate deliberately with UPDATE_COPY_FOR_AI=1. The browser suite covers Today, Upcoming, Calendar, task and course pages, clipboard refusal and fallback, retries, and edits or completions during a slow save. The iOS DR_SELFTEST checks single, all-open, superseded and completed task copies. |
| Frontend interactions | `e2e/app.spec.ts`: demo start, dashboard, task drawer (sources, evidence, history, mark done), import review commit, calendar list, paste-email update, integrations honesty, auth redirect, on desktop and mobile |

## The 14 required scenarios

| # | Scenario | Where it is verified |
|---|---|---|
| 1 | Same assignment from Canvas, Gradescope and Gmail → one task | `engine.test.ts` "merges the same assignment…"; `services.test.ts` demo (ICS + Gradescope page + email → 1 task, 3 sources) |
| 2 | Professor extends a deadline by email | `engine.test.ts` extension + history + stale-feed protection; `gmail.test.ts` (Gmail sync, time inherited); `services.test.ts` (pasted email through review); E2E paste test; manual run with the live DSC 190 repo |
| 3 | Syllabus gives only "Week 5" | `syllabus.test.ts`: `week_only`, no `dueAt`, window Mon–Sun of week 5 |
| 4 | Same course, similar names, different numbers | `engine.test.ts` (Milestone 1 vs 2), `matching.test.ts` (Homework 1 vs 11) |
| 5 | Homework 1 in different courses | `engine.test.ts` (kept separate; course-less email is *ambiguous* and not merged) |
| 6 | Regular + late deadline | `syllabus.test.ts` (Final Project), `gradescope.test.ts`, `canvas-api.test.ts` (`lock_at`), `notifications.test.ts` (overdue alert mentions the open late window) |
| 7 | API token expired | `canvas-api.test.ts`: *Authorization required*, no further auto-sync, tasks kept, one notification |
| 8 | Gmail OAuth revoked | `gmail.test.ts`: `invalid_grant` → *Authorization required* |
| 9 | Canvas feed temporarily unreachable | `feed-outage.test.ts`: *Error* + backoff, tasks intact (not treated as deletions), recovers; a reset feed → *Authorization required* |
| 10 | Same PDF imported twice | `services.test.ts`: duplicate file detected, all previously imported items shown as "already imported", task count unchanged |
| 11 | Exam date in PDF can't be confirmed | `syllabus.test.ts`: "Exam 2: TBA" → `tbd`; finals-week exam → window only |
| 12 | Quoted history conflicts with the latest notice | `email.test.ts`: quoted "due Friday Nov 27" ignored, latest "extended to Sunday" used; HTML Gmail quote ignored for a cancellation |
| 13 | Completed work gets no reminders | `notifications.test.ts`: done and submitted tasks produce no reminders |
| 14 | Background job runs repeatedly | `engine.test.ts` (idempotent ingest), `notifications.test.ts` (repeated/concurrent ticks → one reminder; email sent once), `canvas-api.test.ts` (re-sync creates nothing; concurrent sync refused) |

## Manual end-to-end runs (local, 2026-11-26)

Run against the production build (`next start`), the worker and the SMTP sink:

1. Demo: one-click sandbox, dashboard, calendar, task drawer, review batch.
2. Real local test account: imported **github.com/dsc-courses/dsc190-tools-2026-fa** live through the UI (11 items → "10 new, 1 updated", the syllabus' week-only Final Project merged with the README date).
3. Uploaded the scanned sample PDF: OCR read page 1. Discard tested.
4. Pasted an extension email: matched the existing "Assignment 08: …" and surfaced a conflict (the static page looked newer at the time). Resolved it in the drawer; the change history recorded it. *This exposed two engine bugs that are now fixed and covered by tests.*
5. Email channel: test email delivered to the SMTP sink. A new task due in 2 h produced a reminder that the **worker** emailed with the browser closed.
6. Connected a real public `.ics` URL through the Canvas feed form: fetched over the internet, 317 non-deadline events skipped, URL stored encrypted and shown masked.
7. Cron endpoint: 401 without or with a wrong secret, runs with the secret. A cross-site POST is rejected with 403.
8. Mobile viewport (375 px): dashboard, tasks, integrations, calendar.

## Verification levels

Mock-based tests are **not** described as live verification. Live verification so far covers only the public endpoints listed in [V1_STATUS.md](V1_STATUS.md).
