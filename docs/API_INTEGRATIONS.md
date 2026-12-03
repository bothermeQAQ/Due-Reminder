# Integrations: what is actually supported

Verification levels: **Implemented**, **Unit Tested**, **Integration Tested**, **Live API Verified**, **Awaiting Credentials**, **Awaiting Approval**, **Unsupported** (definitions in [INTEGRATION_RESEARCH.md](INTEGRATION_RESEARCH.md)).

## Canvas

### Calendar Feed (ICS): `src/server/adapters/canvas-ics.ts`

| Item | Detail |
|---|---|
| Input | Private feed URL (`webcal://` accepted) or an uploaded `.ics` |
| Fields | Title (course-code suffix removed), course code, Canvas course id, assignment id → real URL `https://<host>/courses/<cid>/assignments/<aid>`, due time (UTC → user TZ), all-day flag, description, exam start/end for calendar events, `DTSTAMP` as evidence time, cross key `canvas:<host>:assignment:<id>` |
| Event types | Assignments, sub-assignments (checkpoints), assignment overrides (mapped to the parent assignment). Calendar events are kept when they look like exams or deadlines; lectures and office hours are skipped (configurable) |
| Recurrence / TZ | `RRULE`, `EXDATE`, `RECURRENCE-ID`, `VTIMEZONE` (incl. Windows TZIDs), floating times, DST |
| Sync | Automatic (default hourly), manual "Sync now", leases, backoff on failures |
| Removal | Items missing from the feed are flagged `removed_at_source` only within −30 to +366 days of now (Canvas' feed window). Older items are kept |
| Errors | HTTP 400/401/403/404 → *Authorization required* ("feed was reset"). Network/5xx → *Error*, retried with backoff; existing tasks are untouched |
| Not available | Submission status, "until"/late dates, announcements (use REST) |
| Status | Implemented · Unit Tested · Integration Tested (local server) · live fetch path verified with a public `.ics` feed · **a real Canvas feed has not been tested yet (Awaiting Credentials: your feed URL)** |

### REST API: `src/server/adapters/canvas-api.ts`

| Item | Detail |
|---|---|
| Auth | User access token, or OAuth2 (`/login/oauth2/auth`, `/login/oauth2/token`, 1-hour access tokens refreshed automatically) |
| Endpoints | `users/self`, `courses?enrollment_state=active&include[]=term,syllabus_body`, `courses/:id/assignments?include[]=submission`, `courses/:id/quizzes`, `calendar_events?type=event&context_codes[]…`, `announcements?context_codes[]…` |
| Fields | Name, description, `due_at`, `lock_at` (used as late deadline when later than due), `unlock_at` (release), `html_url`, submission (`submitted`/`graded`/`late`/`missing`/`excused`/`not_submitted`), Gradescope-linked detection (`external_tool_tag_attributes.url` contains gradescope.com → cross key `gradescope:assignment:<id>`) |
| Announcements / syllabus | Parsed by the message/document extractor. Extensions in announcements can update tasks. The syllabus always goes to Import Review |
| Reliability | `Link` pagination, 403 "Rate Limit Exceeded"/429 → exponential backoff, slows down when `X-Rate-Limit-Remaining` < 100, 5xx retries, 401 → refresh (OAuth) or *Authorization required* |
| Multi-school | Any Canvas base URL |
| Status | Implemented · Integration Tested against a mock Canvas server · live: `canvas.ucsd.edu` returns 401 + `WWW-Authenticate: Bearer realm="canvas-lms"` without a token · **Awaiting Credentials / Approval** (UCSD student token policy unknown; OAuth needs a school developer key) |

## Gradescope: `src/server/adapters/gradescope.ts`, `email.ts`

| Path | What you get | Status |
|---|---|---|
| Direct API / login | — | **Unsupported**: no official student API; robots.txt disallows `/courses/`; SSO password collection is not allowed |
| Saved course page (`.html`) | Course, name, release, due, late due, submission status / score, assignment URL, cross key | Implemented · Unit Tested against a page built from the structure used by the open-source `gradescope-api` parser. **Not yet checked against a real saved page.** |
| Pasted table text | Same fields (minus ids) | Implemented · Unit Tested |
| Via Canvas | Gradescope-linked Canvas assignments (REST), or assignments synced to Canvas (feed) | Implemented |
| Via email | Submission receipts mark tasks *submitted*; "graded" mails mark *graded* | Implemented · Unit Tested (heuristic; no official template was available) |

## Gmail: `src/server/adapters/gmail.ts`, `email.ts`, `services/integrations.ts`

| Item | Detail |
|---|---|
| OAuth | Authorization-code flow with PKCE (S256) and a single-use `state` bound to the signed-in user; `access_type=offline`, `prompt=consent` |
| Scope | `https://www.googleapis.com/auth/gmail.readonly` only |
| Search | Server-side `q` built from the user's filters: senders (default: instructure.com, gradescope.com, gradescopemail.com, campuswire.com), course codes, labels, `.edu` + deadline keywords, look-back days. Excludes spam/trash/chats |
| Incremental sync | `after:<last sync − 1h>` plus a processed-message table (no re-processing); oldest first so later announcements win; ≤ 100 messages per sync |
| Parsing | `format=raw` → MIME parse → quoted replies and signatures removed → forwarded messages unwrapped (their own `Date` becomes the reference) → Canvas templates (*Assignment Due Date Changed*, *Assignment Created*), Gradescope receipts, generic instructor announcements, Ed Discussion / Piazza / Campuswire notification emails (always routed to Review, because forums also email student posts), `.ics` attachments |
| Stored | Message id, thread id, RFC Message-ID, subject, sender, date, classification, item count; short evidence snippets on tasks. **No message bodies** |
| Evidence link | `https://mail.google.com/mail/u/0/#search/rfc822msgid:<id>` |
| Token handling | Encrypted at rest; refreshed on expiry or 401; `invalid_grant` → *Authorization required* + notification |
| Disconnect | Revokes the grant at Google, deletes the stored secret and processed-message log, and optionally deletes Gmail-only tasks |
| AI | Only with operator config + the user's Gmail-specific opt-in (Limited Use) |
| Status | Implemented · Integration Tested against a mock Google OAuth/Gmail server · live: unauthenticated `users/me/profile` → 401 · **Awaiting Credentials** (OAuth client from Google Cloud Console + your consent) |

`.eml` upload and pasted email text use the same parser (Implemented · Unit Tested with RFC-822 fixtures).

## Syllabus: `src/server/adapters/syllabus.ts`, `core/extract.ts`

- Text PDFs: positioned text → lines → columns → schedule tables aligned to header columns; headings; wrapped paragraphs re-joined; page numbers kept.
- Scanned PDFs: pages without a text layer are rendered (pdf.js + @napi-rs/canvas) and OCR'd with tesseract (≤ 10 pages). Unreadable pages are reported, not guessed.
- Detects course code/name and term. Extracts homework, assignments, quizzes, exams, midterms, finals, projects, presentations, papers, readings, labs and discussion posts.
- Handles: explicit dates/times, "Due next Friday" (relative to the chosen reference date), "Week 5" (window, no invented day), "Friday of Week 3", "every Sunday" (series, low confidence), "Final Exam during finals week" (window), "November 20–22" (window), "TBD/TBA", late deadlines, midnight, missing year (term-based).
- Re-importing the same file is detected (content hash). A revised syllabus updates the same items (stable per-course ids).
- Status: Implemented · Unit Tested (text PDF, scanned PDF with OCR, pasted text) · verified in the running app.

## Course websites & GitHub: `src/server/adapters/web.ts`

- HTML pages, Markdown, plain text. GitHub repos are crawled through the tree API, reading course-like Markdown (README, syllabus, schedule, assignments, projects, labs; ≤ 40 files). `blob`/`tree`/`raw` URLs are supported.
- Assignment pages lend their H1 as the title to "Due:" lines. Prose mentions ("a Python project…") are ignored unless they state a deadline. Recurring rules that duplicate listed items are pruned.
- Change detection: content hashes per page; stable ids per item, so a changed date updates the same task. Evidence time is the server's `Last-Modified` (never the fetch time).
- First import goes to review; later syncs apply automatically.
- Status: Implemented · Integration Tested · **Live API Verified** on `github.com/dsc-courses/dsc190-tools-2026-fa` (Assignments 01–08 with exact due dates, Final Project with late deadline).

## Notifications: `src/server/notifications/*`

| Channel | Status |
|---|---|
| In-app | Implemented · verified in the running app |
| Email (SMTP) | Implemented · Integration Tested with a real SMTP server · verified end-to-end: the worker emailed a reminder to the local SMTP sink with the browser closed |
| Web Push (VAPID) | Implemented (service worker `public/sw.js`, subscription API, 404/410 cleanup) · **not verified with a real browser push service yet** |
