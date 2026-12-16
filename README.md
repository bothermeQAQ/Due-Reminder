# Due Reminder

Due Reminder brings academic deadlines into one list, with the source evidence for every date. What a source states is added at once; Review holds only what it leaves open or unclear.

- **Web app:** https://due-reminder.onrender.com (free hosting: the first load after an idle period can take up to a minute)
- **Project page:** https://bothermeqaq.github.io/Due-Reminder/
- **iPhone and iPad:** [Due Reminder: Class Deadlines](https://apps.apple.com/us/app/due-reminder-class-deadlines/id6842716182) on the App Store

See also [public-course coverage](docs/COVERAGE.md), [real account setup](docs/REAL_ACCOUNT_SETUP.md) and [reminder delivery](docs/REMINDERS.md).

![Today in a fictional demo account](public/screenshots/landing/today-light.png)

## What it does

| Source | How | Notes |
|---|---|---|
| **Canvas** | Calendar Feed URL (recommended), `.ics` upload, REST API with token, or OAuth2 with a school developer key | Feed needs no approval; REST adds submission status, "until" dates, announcements and the syllabus. |
| **Gradescope** | Saved course-page import, pasted table, Gradescope-linked Canvas assignments, submission-receipt emails | There is no official student API, so Due Reminder never asks for a Gradescope/SSO password. |
| **Gmail** | OAuth 2.0, read-only `gmail.readonly`, server-side filtered search, incremental sync | `.eml` upload and pasted emails use the same parser. |
| **Class announcements** | Ed Discussion and Piazza notification emails through Gmail, or paste one Ed, Piazza, Teams or other forum post with its posting date | Forum emails include student posts, so their items always go to Review. Review the quoted text and proposed change before updating a task. |
| **Schedule spreadsheets** | Link a Google Sheet shared as "Anyone with the link" (or a public CSV/TSV link), upload CSV/TSV, or paste cells copied from Excel or Google Sheets | Linked sheets are re-checked like course websites, and rows with a clear date are added at once. Include Title and Due date headers, with optional Course and Time. Each task retains its source row. A numeric date like 2/3 follows the order the rest of its column shows. |
| **Syllabus** | PDF (text layer + OCR for scans) or pasted text | Handles tables, "Week 5", "Finals week", "every Sunday", TBD, late deadlines. |
| **Websites / GitHub** | Public URLs and repositories, re-synced for changes | SSRF-safe fetching. Tested on `dsc-courses/dsc190-tools-2026-fa`. |

Core engine:

- **Deduplication** uses cross-source IDs and course, title, number, type and date. Different courses and different numbers are never merged.
- **Change detection** keeps a full history: old value, new value, source, evidence and time.
- **Conflicts** go to you to decide. A source that keeps reporting the same stale value never overrides a newer announcement.
- **Dates are timezone- and DST-aware.** Relative dates are resolved from an explicit reference date. A missing year is inferred from the academic term. Unknown dates stay "TBD" instead of being guessed.
- **Every task links to its evidence:** the quoted text, PDF page, email or Canvas link.

## Run it locally (one command)

After the first-time setup below, this builds the app, applies migrations and starts the server with the background scheduler built in. Reminders keep firing while the browser is closed, and no separate worker is needed:

```bash
npm run local          # http://localhost:3000  (later: `npm run local:start` to skip the rebuild)
```

## Quick start (local)

Requirements: Node 22.19+ LTS or Node 24 LTS, PostgreSQL 14+, optionally `tesseract` (OCR).

```bash
npm install
cp .env.example .env
npm run keys            # prints ENCRYPTION_KEY, CRON_SECRET, VAPID keys → paste into .env
createdb due_reminder   # or point DATABASE_URL at any Postgres
npm run db:migrate
npm run local                   # build + start with the built-in scheduler → http://localhost:3000
# or, as separate processes:  npm run build && npm start   +   npm run worker
```

Open http://localhost:3000. Sign in or create an account.

Local signup on 2.0 needs a school email code. Run `npm run mail-sink` in a second terminal and use a fictional address at example.edu. Read the code in `.data/mail/`. Before starting the app, set `SMTP_HOST=127.0.0.1 SMTP_PORT=2525 SMTP_IGNORE_TLS=true SMTP_FROM="Due Reminder <noreply@localhost>"` in `.env`.

## iPhone app

[On the App Store](https://apps.apple.com/us/app/due-reminder-class-deadlines/id6842716182) for iOS and iPadOS 17 or later. `ios/` holds the native SwiftUI app. It uses the same server and account: Today, Upcoming, Calendar, Tasks,
Review, Sources, Notifications and Settings, with reminders scheduled on the phone so they arrive with the
app closed. Open `ios/DueReminder.xcodeproj` in Xcode 26 and run it on a simulator while the web app runs on
this Mac. See [ios/README.md](ios/README.md).

## Tests

```bash
npm test                # unit + integration tests (PGlite Postgres, mock Canvas/Google servers, real SMTP)
npm run test:e2e        # Playwright browser tests (desktop + mobile) against a running app
npm run typecheck && npm run lint
```

See [docs/TESTING.md](docs/TESTING.md) for what each suite covers, including the 14 required scenarios.

## Screenshots

| Task inspector | Mobile calendar |
|---|---|
| ![Inspector](public/screenshots/landing/inspector-light.png) | ![Calendar](public/screenshots/landing/mobile-calendar-dark.png) |

Regenerate with `PLAYWRIGHT_CHROMIUM_PATH=… npx tsx scripts/screenshots.ts` while the app is running.

## Documentation

- [docs/SETUP.md](docs/SETUP.md): environment variables, Google Cloud / Canvas setup, email, push, deployment
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): layers, data model, engine rules, background jobs
- [docs/API_INTEGRATIONS.md](docs/API_INTEGRATIONS.md): what each integration really supports
- [docs/INTEGRATION_RESEARCH.md](docs/INTEGRATION_RESEARCH.md): API and policy research with sources
- [docs/TESTING.md](docs/TESTING.md): test suites and verification levels
- [docs/SECURITY.md](docs/SECURITY.md): threat model and controls
- [docs/V1_STATUS.md](docs/V1_STATUS.md): honest status, live verification log, known issues, next steps

## Tech

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · PostgreSQL + Drizzle ORM · Zod · Luxon + chrono-node · ical.js · unpdf/pdf.js + tesseract · mailparser · Nodemailer · web-push · Vitest + PGlite · Playwright. Optional AI extraction goes through a provider adapter. It is off unless the server configures it and the student opts in; code validates every item and computes every date, and what it can't confirm goes to Review ([docs/AI_PROVIDER_INTEGRATION.md](docs/AI_PROVIDER_INTEGRATION.md)).

## License

MIT
