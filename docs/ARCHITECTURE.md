# Architecture

## Layers

```
src/
├─ app/                     Next.js routes
│  ├─ (app)/…               UI pages (client components) — talk ONLY to /api via src/lib/api.ts
│  ├─ api/…                 REST route handlers — auth + validate + call one service function
│  ├─ page.tsx, login, signup
├─ components/              Presentation only (ui primitives, shell, tasks, review…)
├─ lib/                     Client-safe: API client (SWR), DTO types (the API contract), formatting
└─ server/                  Everything below is server-only
   ├─ db/                   Drizzle schema + client (PostgreSQL; PGlite in tests)
   ├─ core/                 Pure domain logic, no I/O: types, normalisation, dates, extraction, matching policy, terms
   ├─ engine/               ingest.ts (dedupe / change detection / conflicts / removal), courses.ts
   ├─ adapters/             One module per source: canvas-ics, canvas-api, gmail, email, gradescope, syllabus, web, html
   ├─ intelligence/         Deadline engine V2: shared public sources, semantic extraction (off), validation, merge
   ├─ notifications/        queue (idempotent create), scheduler (reminders/overdue/digest/delivery), channels (SMTP, Web Push)
   ├─ services/             Use-cases called by routes: tasks, imports, uploads, integrations (sync runner), catalog, dashboard, settings, accounts, demo
   ├─ jobs/tick.ts          The background tick
   ├─ auth/, security/      Sessions, passwords, crypto, SSRF-safe fetch, rate limiting
   └─ http.ts               Route helpers (auth, CSRF origin check, JSON limits, errors)
```

The UI is deliberately decoupled. Pages and components only import `src/lib/*` and `src/components/*`. To redesign the frontend, keep `src/lib/api.ts` and `src/lib/types.ts`; everything else under `src/app/(app)` and `src/components` can be replaced.

## Data flow

```
 Source adapter ──► Candidate[] (core/types.ts, zod-validated)
                        │
         ┌──────────────┴───────────────┐
   uploads / first web import      automatic sync (Canvas feed/API, Gmail, web re-sync)
         │                               │
   Import Review batch             routeCandidates(): structured or ≥ threshold or
   (preview = real engine           "updates a known task" → apply; else → review batch
    in a rolled-back txn)                │
         └──────────────┬───────────────┘
                        ▼
              engine/ingest.ts  (one transaction)
   identify ─► match ─► decide (apply / conflict / ignore) ─► record history ─► notify
                        │
   tasks · task_sources (evidence) · task_changes · task_conflicts · notifications
```

### Candidate

Every adapter produces the same shape: course hint, title, type, number, `dueAt` / `startAt` / `endAt` / `lateDueAt` / `releaseAt` (ISO), `allDay`, `dateStatus` (`confirmed | time_assumed | derived | week_only | tbd`), `dateText`, submission status, intent (`new | reminder | extension | change | cancellation | submission | info`), evidence text + location (page, email, URL), `evidenceAt` (when the *source* said it), confidence, `crossKeys` (e.g. `canvas:<host>:assignment:<id>`, `gradescope:assignment:<id>`), and `externalId` (stable per source item).

## Data model (PostgreSQL)

| Table | Purpose |
|---|---|
| `users`, `sessions`, `user_settings` | Accounts (scrypt), hashed session tokens, preferences (reminder offsets, channels, digest, sync interval, auto-import threshold, AI consent, current term) |
| `user_identities`, `email_verifications` | Apple and Google sign-ins keyed by provider subject (Apple refresh token encrypted for revocation); hashed single-use email verification links ([ACCOUNTS.md](ACCOUNTS.md)) |
| `terms`, `courses` | Academic terms (week-1 Monday, finals window), courses with aliases and Canvas/Gradescope ids, colour, mute |
| `tasks` | The unified task (all required fields: course, term, title, type, description, release/start/due/end/late dates, timezone, completion, submission status, lifecycle, URL, confidence, `due_source_id`, `due_locked_by_user`, soft-delete tombstone, timestamps, `last_synced_at`) |
| `task_sources` | One row per (source type, external id): evidence, location, `evidence_at`, last observed values, cross keys, first/last seen, `removed_at` |
| `task_changes` | Append-only history (field, old, new, kind auto/user/conflict_resolved, source, evidence, time) |
| `task_conflicts` | Disagreements awaiting the user (pending/accepted/rejected) |
| `integrations`, `sync_runs`, `processed_messages` | Connections (encrypted secret, non-secret config, status, cursor, lease, backoff), sync history, Gmail message metadata (no bodies) |
| `import_batches`, `import_items` | Import Review (content hash for duplicate files, engine preview per item, user edits/decisions) |
| `notifications`, `notification_deliveries`, `push_subscriptions` | Idempotent notifications (`unique(user_id, dedupe_key)`), per-channel delivery state, Web Push endpoints |
| `oauth_states`, `rate_limits` | OAuth CSRF/PKCE state; rate-limit windows and job leases |
| `public_sources`, `source_versions`, `course_offerings` | Shared: one row per public course URL (fetch lease, current version), its parsed content by hash, and the offering it belongs to (institution, term, course) |
| `extraction_runs`, `source_obligations` | Semantic readings keyed by everything that can change a result, with status, lease, attempts and reported usage; each reading's obligations for change detection. Public runs are shared; private runs belong to one user |
| `chat_institutions`, `chat_rooms`, `chat_memberships`, `chat_applications`, `chat_messages`, `chat_reports`, `chat_blocks`, `chat_bans`, `chat_moderation_actions`, `chat_course_links`, `staff_roles` | Class chats: one room per school + term + course code + optional section, reviewed requests, members, messages with a per-room sequence for polling, reports, blocks, bans, the staff activity log and administrator roles ([CLASS_CHAT.md](CLASS_CHAT.md)) |

Every user-owned row carries `user_id`, and every service query filters on it. That column is the isolation boundary, and the tests check it. Class chat rows are shared within a room instead: `server/community/access.ts` decides on every request whether the account may read, post or moderate there, and nothing from a chat reaches tasks, courses or reminders. The shared tables hold only public content and what was read from it; private links and files never enter them ([DEADLINE_ENGINE.md](DEADLINE_ENGINE.md#shared-course-intelligence)).

## Engine rules (engine/ingest.ts, core/matching.ts)

1. **Identity.** A known `(source_type, external_id)` updates the same task. Re-running any sync or re-importing a file is idempotent.
   Calendar entries that happen at a time (lectures, meetings) are known by the feed's own id and occurrence, are never merged with another entry of the same feed by title, and are cancelled only by that id: one meeting, that one and later ones, or the whole series. A cancellation needs no title or time, applies whether or not all events are included, and adds nothing when the student doesn't have the entry. A cancelled entry that returns comes back unless the student cancelled it.
2. **Matching.** A shared cross key (e.g. the same Canvas assignment id) is a match by definition. Otherwise matching needs the same course and compatible type, and the number must not differ ("Homework 1" ≠ "Homework 11"). It then scores title similarity (including subtitle containment: "Assignment 08" ⊂ "Assignment 08: SSH") and date proximity. A score ≥ 0.70 merges; 0.50–0.70 is reported as a possible duplicate. When no course is known and two courses have equally good matches, the result is *ambiguous* and nothing is merged.
3. **Due-date decision** (`decideDueChange`):
   - Only **new observations** move a deadline. A source repeating the value it already reported never reverts a newer change.
   - A user-edited deadline is locked: later automatic changes become conflicts.
   - The source that owns the deadline may update it.
   - Change announcements (extension or change intent, confidence ≥ 0.6) apply when they are newer than the owner's evidence. Otherwise they become a conflict.
   - Platform snapshots (Canvas ICS/API, Gradescope page) apply when their authority ≥ the owner's. If a later announcement owns the deadline, the result is a conflict.
   - Other sources apply only when more authoritative and confident. Otherwise they become a conflict, or are ignored if their confidence is low.
   - Authority order: manual 100 › Canvas API 90 › Canvas ICS = Gradescope page 85 › web/GitHub 70 › Gmail/.eml 65 › pasted email / Gradescope email 60 › syllabus 50.
4. **Time inheritance.** "Extended to Sunday" with no time keeps the task's original time of day.
5. **Cancellations** need a confident match. Low confidence becomes a conflict.
6. **Removal.** Items that disappear from a snapshot are marked `removed_at_source` only inside the window the snapshot covers. For the Canvas feed, that window is −30 to +366 days, as verified in canvas-lms source.
7. **History.** Every applied change of due date, late date, lifecycle or submission status is recorded with its evidence. User edits are recorded as `user`.

## Dates (core/dates.ts)

chrono-node finds date expressions; Due Reminder decides the year, timezone and meaning:

- Years: a missing year is inferred from the term window. Without a term, it is the year closest to the reference date, so past dates are not pushed into next year.
- Relative dates: "next Friday" is resolved against an explicit reference (email `Date:` header, syllabus reference date) and flagged as ambiguous. A bare weekday means the upcoming one.
- "Week N", "Friday of Week 3", "finals week" use the term's week-1 Monday and finals window. Recurrences like "every Sunday" / "Tuesdays" are expanded across instructional weeks at local wall time, so they stay correct across DST.
- A missing time is stored as 23:59 local and flagged `time_assumed`. Exams with no time sit at the start of the day.
- "Midnight" means 11:59 PM of the named day. En-dash ranges are normalised.

## Background jobs

`jobs/tick.ts` runs syncs that are due, then reminders (only the *current* offset window, deduplicated by `reminder:<task>:<offset>:<dueAt>` so a changed deadline re-arms), overdue alerts, daily digests, email/push delivery with retries, queued semantic readings (only when a provider is configured), and cleanup. The tick also runs class chat retention (`community/cleanup.ts`). A DB lease prevents overlapping ticks. Integration leases prevent double syncs, and unique dedupe keys prevent duplicate notifications. There are three triggers: `npm run worker`, `GET|POST /api/cron/tick` with `CRON_SECRET`, or `ENABLE_INPROCESS_SCHEDULER=true` (`src/instrumentation.ts`).

## Deadline engine and semantic extraction

Rule-based extraction runs on every source. Semantic extraction (`server/intelligence/`) is provider-independent and off: no provider is integrated, and it needs the owner's configuration and each student's opt-in (email a second one). A model only describes what a source says, with verbatim evidence; deterministic code validates it and computes every date, and its items are routed like any other source's, with optional, conditional and unclear ones in Review. See [DEADLINE_ENGINE.md](DEADLINE_ENGINE.md) and [AI_PROVIDER_INTEGRATION.md](AI_PROVIDER_INTEGRATION.md).

## Demo mode

`POST /api/demo` creates an isolated `is_demo` user that expires after 24 hours. It is seeded by running the **real** parsers on generated sample files (Canvas ICS, Gradescope page, extension email, syllabus PDF) for fictional courses `DEMO 101` / `DEMO 202`, with dates relative to today. Demo users cannot connect real accounts and never send email or push. `npm run seed:grader` creates a persistent demo login for reviewers.
