# Testing

## How to run

```bash
npm test               # Vitest: unit + integration (no external services needed)
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint (Next.js config)

# 2.0 browser signup tests need SIGNUP_AUDIENCE=school, the default .edu policy
# and only the local SMTP sink as configured in SETUP.md. No real delivery service.
# Run npm run mail-sink in a separate terminal. E2E_MAIL_DIR defaults to .data/mail.
# Browser E2E (Playwright) against a running app:
npm run build && npm start &          # needs DATABASE_URL etc.
npm run test:e2e                      # desktop + mobile (Pixel 7) projects
# Reuse an already-installed Chromium instead of downloading one:
PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome-headless-shell npm run test:e2e
```

Integration tests run against an **in-process PostgreSQL (PGlite)** with the real migrations, a programmable **mock HTTP server** (Canvas API, Google OAuth and Gmail API, ICS feeds, web pages) and a **real SMTP server** (`smtp-server`). Tests run with `TZ=UTC`, so any accidental reliance on the machine's timezone fails.

## Results (2026-11-26)

| Suite | Result |
|---|---|
| Vitest unit + integration | **14 files, 114 tests, all passing** |
| Playwright E2E | **12 tests (6 × desktop + mobile), all passing** |
| `tsc --noEmit` | clean |
| ESLint | 0 errors, 1 intentional warning (global 401 redirect in the API client) |
| Production build (`next build`) | succeeds |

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
| Migrations | `integration/migration-upgrade.test.ts`: 0004 applied to a populated database |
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
