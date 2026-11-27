# Due Reminder

Due Reminder collects a university student's deadlines from Canvas, Gradescope, Gmail, syllabus PDFs and course websites, merges duplicates across platforms, notices when an instructor moves or cancels a deadline, and sends reminders (in-app, email, browser push) before things are due, even with the browser closed. It is built for UCSD students but works with any Canvas school.

> **Status: V1 (development).** This is the first working version for the UCSD DSC 190 (Fall 2026) final project. It is not the final submission. What actually works and what has been verified is documented in [docs/V1_STATUS.md](docs/V1_STATUS.md).

![Due Reminder dashboard (demo data)](docs/screenshots/dashboard.png)

## What it does

| Source | How | Notes |
|---|---|---|
| **Canvas** | Calendar Feed URL (recommended), `.ics` upload, REST API with token, or OAuth2 with a school developer key | Feed needs no approval; REST adds submission status, "until" dates, announcements and the syllabus. |
| **Gradescope** | Saved course-page import, pasted table, Gradescope-linked Canvas assignments, submission-receipt emails | There is no official student API, so Due Reminder never asks for a Gradescope/SSO password. |
| **Gmail** | OAuth 2.0, read-only `gmail.readonly`, server-side filtered search, incremental sync | `.eml` upload and pasted emails use the same parser. |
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

Requirements: Node 20+, PostgreSQL 14+, optionally `tesseract` (OCR).

```bash
npm install
cp .env.example .env
npm run keys            # prints ENCRYPTION_KEY, CRON_SECRET, VAPID keys → paste into .env
createdb due_reminder   # or point DATABASE_URL at any Postgres
npm run db:migrate
npm run local                   # build + start with the built-in scheduler → http://localhost:3000
# or, as separate processes:  npm run build && npm start   +   npm run worker
```

Open http://localhost:3000. Click **Try the demo** for a private sandbox with fictional sample courses (no accounts needed), or create an account.

Optional local email testing: run `npm run mail-sink`. Then set `SMTP_HOST=127.0.0.1 SMTP_PORT=2525 SMTP_IGNORE_TLS=true SMTP_FROM="Due Reminder <noreply@localhost>"` in `.env`.

## Tests

```bash
npm test                # 114 unit + integration tests (PGlite Postgres, mock Canvas/Google servers, real SMTP)
npm run test:e2e        # Playwright browser tests (desktop + mobile) against a running app
npm run typecheck && npm run lint
```

See [docs/TESTING.md](docs/TESTING.md) for what each suite covers, including the 14 required scenarios.

## Screenshots

| | |
|---|---|
| ![Tasks](docs/screenshots/tasks.png) | ![Task sources](docs/screenshots/task-sources.png) |
| ![Import review](docs/screenshots/review.png) | ![Calendar](docs/screenshots/calendar.png) |
| ![Integrations](docs/screenshots/integrations.png) | ![Mobile](docs/screenshots/mobile-dashboard.png) |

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

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · PostgreSQL + Drizzle ORM · Zod · Luxon + chrono-node · ical.js · unpdf/pdf.js + tesseract · mailparser · Nodemailer · web-push · Vitest + PGlite · Playwright. The AI extraction is optional: Anthropic Claude with schema-validated output, off by default.

## License

MIT
