# Integration Research

_Research date: 2026-11-26. Author: Due Reminder V1 development._

This document records what each data source actually offers a **normal student account**, how
Due Reminder integrates with it, and what was verified. It is deliberately conservative: anything
not confirmed by official documentation, source code, or a live request is labelled as such.

Verification vocabulary used throughout the project:

| Level | Meaning |
|---|---|
| **Implemented** | Code exists and is wired into the app. |
| **Unit Tested** | Pure logic covered by automated tests with fixtures. |
| **Integration Tested** | Exercised end-to-end through adapters + database (mock HTTP servers / PGlite / real SMTP sink). |
| **Live API Verified** | Called the real third-party endpoint and observed the documented behaviour. |
| **Awaiting Credentials** | Needs OAuth client / token that only the user can create. |
| **Awaiting Approval** | Needs approval from the school or platform (developer key, app verification). |
| **Unsupported** | Not possible within platform rules for a student account. |

---

## 1. Canvas LMS

### 1.1 Canvas Calendar Feed (ICS) — primary Canvas path

**How a student gets it.** Canvas → Calendar → "Calendar Feed" shows a private URL of the form
`https://<canvas-host>/feeds/calendars/user_<opaque>.ics`
([Instructure guide](https://community.canvaslms.com/t5/Student-Guide/How-do-I-view-the-Calendar-iCal-feed-to-subscribe-to-an-external/ta-p/331)).
No developer key, token, or school approval is needed — it is the same feed students paste into
Google Calendar. The URL is a bearer secret: anyone holding it can read the student's calendar.

**Verified from Canvas source code** (`instructure/canvas-lms`, `app/models/calendar_event.rb`
`IcalEvent#to_ics` and `app/controllers/calendar_events_api_controller.rb#public_feed`, read via the
GitHub API on 2026-11-26):

- Feed window: events from **30 days ago to 366 days ahead** (`@start_date = 30.days.ago`,
  `@end_date = 366.days.from_now`). ⇒ an assignment disappearing from the feed is only a deletion
  signal if its date is still inside that window. Due Reminder implements exactly this rule.
- `UID` is `event-<type>-<id>`: `event-assignment-123`, `event-calendar-event-456`,
  `event-sub-assignment-…` (checkpoints), and `event-assignment-override-…` when an override applies
  to the student.
- `SUMMARY` is `<title> [<course_code>]`; override events are `<title> (<override title)> [<course_code>]`.
- `DTSTART`/`DTEND` are UTC with seconds zeroed (an 11:59:59 PM deadline appears as 11:59 PM);
  assignments use `due_at` for both. All-day items use `DTSTART;VALUE=DATE` and no `DTEND`.
- `URL` is `https://<host>/calendar?include_contexts=course_<courseId>&month=..&year=..#assignment_<id>`,
  so the Canvas course id and assignment id can be recovered and turned into the real assignment URL
  `https://<host>/courses/<courseId>/assignments/<id>`.
- `DTSTAMP` is the object's `updated_at`. Canvas does not emit `RRULE`, but generic ICS files can,
  so recurrence is still handled.

**Live check (2026-11-26).** `GET https://canvas.ucsd.edu/feeds/calendars/user_<invalid>.ics` → `400`,
confirming the feed route exists on UCSD's instance. A real feed URL is needed to fetch data
(**Awaiting Credentials** — only the student can copy it).

**Decision.** ICS is the default Canvas integration. It is independent of REST API approval, works
for any Canvas school, and gives assignment/quiz/event due dates. It does **not** give submission
status, late ("until") dates, or announcements — those need the REST API.

### 1.2 Canvas REST API

Docs: [developerdocs.instructure.com](https://developerdocs.instructure.com/services/canvas).

- **Auth options.**
  1. *Manually generated user access token* (Account → Settings → New Access Token). Since 2025,
     Canvas admins can prevent students from generating tokens, and student-created tokens must expire
     (≤ 120 days per Instructure's
     ["Strengthening Security…" post](https://community.canvaslms.com/t5/The-Product-Blog/Strengthening-Security-in-Canvas-Updates-to-User-Access-Token/ba-p/660299)).
     Instructure has announced plans to move beyond user-generated tokens
     ([Security-First API Access](https://community.instructure.com/en/instructure/discussion/667667/security-first-api-access-our-plans-to-move-beyond-user-generated-access-tokens));
     the earliest possible retirement reported is December 2027 and no firm date is set.
  2. *OAuth2 with a Developer Key* — "For Canvas Cloud (hosted by Instructure), developer keys are
     issued by the admin of the institution"
     ([OAuth2 docs](https://developerdocs.instructure.com/services/canvas/oauth2/file.oauth)).
     Endpoints `GET /login/oauth2/auth`, `POST /login/oauth2/token` (authorization_code and
     refresh_token grants), `DELETE /login/oauth2/token`. Access tokens last **1 hour**; refresh does
     not rotate the refresh token.
- **UCSD policy.** No public UCSD page about student API tokens was found. Many peer institutions
  (TAMU, UF, Missouri) forbid student tokens; others require faculty sponsorship (Cornell,
  Northwestern). ⇒ For UCSD the REST path is **Awaiting Approval** until the student confirms token
  generation is allowed for their account, or UCSD issues a developer key. Due Reminder never scrapes
  Canvas HTML or uses SSO passwords.
- **Live check (2026-11-26).** `GET https://canvas.ucsd.edu/api/v1/users/self` without a token →
  `401` with `WWW-Authenticate: Bearer realm="canvas-lms"`, `X-Rate-Limit-Remaining: 700.0`,
  `X-Request-Cost: 0.0084`. `GET /login/oauth2/auth?client_id=1…` → `401` (unknown client, as
  expected without a developer key).
- **Endpoints used by the adapter** (all documented):
  - `GET /api/v1/users/self` — token check.
  - `GET /api/v1/courses?enrollment_state=active&include[]=term&include[]=syllabus_body` — courses,
    term, syllabus HTML.
  - `GET /api/v1/courses/:id/assignments?include[]=submission&order_by=due_at` — `due_at`,
    `lock_at` (used as the late/"until" deadline), `unlock_at` (release), `html_url`,
    `submission_types` (`online_quiz`, `external_tool`…), `external_tool_tag_attributes.url`
    (reveals Gradescope-linked assignments), and the student's `submission`
    (`workflow_state`, `submitted_at`, `late`, `missing`, `excused`).
  - `GET /api/v1/courses/:id/quizzes` — classic quizzes not represented as assignments.
  - `GET /api/v1/calendar_events?type=event&context_codes[]=course_:id&start_date&end_date` —
    instructor calendar events (exams); filtered to academic-deadline keywords.
  - `GET /api/v1/announcements?context_codes[]=course_:id&start_date&end_date` — announcement text,
    run through the same deadline/change extractor used for emails.
  - (`GET /api/v1/planner/items` was evaluated; assignment+submission data is richer for our needs.)
- **Pagination**: `Link` header with `rel="next"`; `per_page` has an unspecified max (we use 100)
  ([pagination docs](https://developerdocs.instructure.com/services/canvas/basics/file.pagination)).
- **Throttling**: leaky bucket per token; `X-Request-Cost` and `X-Rate-Limit-Remaining` headers;
  throttled requests return `403 Forbidden (Rate Limit Exceeded)` (docs text says 429 in one place —
  the adapter treats both as throttling and backs off). Sequential requests are "unlikely to be
  throttled" ([throttling docs](https://developerdocs.instructure.com/services/canvas/basics/file.throttling)).
- **Errors**: `401` + `WWW-Authenticate` = invalid/expired token → integration moves to
  *Authorization Required*; `403` without throttle text = permission problem.
- **Multi-school**: base URL is configurable per integration (`https://<school>.instructure.com`,
  `https://canvas.ucsd.edu`, …); OAuth client credentials are configured per instance.

---

## 2. Gradescope

- **Official API**: none for students. Gradescope publishes no public REST API, OAuth program, or
  calendar feed for student accounts (no official documentation found; Gradescope's help center only
  documents instructor features and LTI).
- **robots.txt (live, 2026-11-26)**: `Disallow: /courses/`, `/auth/`, `/account` — automated access
  to course pages is disallowed.
- **Open-source libraries**: [`nyuoss/gradescope-api`](https://github.com/nyuoss/gradescope-api)
  (PyPI `gradescopeapi`) and `gradescopecalendar` log in with **email + password** and scrape HTML.
  UCSD students sign in through UCSD SSO (often with MFA), and the project brief forbids collecting
  SSO passwords or bypassing MFA ⇒ **Direct Gradescope API integration: Unsupported.**
- **What the student course page contains** (from the library's parser,
  `classes/_helpers/_assignment_helpers.py`): rows `tr[role=row]`, assignment name in `th`
  (`a[href=/courses/<cid>/assignments/<aid>/submissions/<sid>]` or
  `button.js-submitAssignment[data-assignment-id]`), status text / score in the next `td`, and
  `time.submissionTimeChart--releaseDate[datetime]` plus one or two
  `time.submissionTimeChart--dueDate[datetime]` (second = late due date).

**Compliant integration paths implemented as separate adapters**

1. **Gradescope page import (user-initiated)** — the student saves their own Gradescope course page
   (⌘S / Ctrl+S → "Webpage, HTML only") or copies the assignment table text, and uploads/pastes it.
   Due Reminder parses the `datetime` attributes above. No credentials, no automated requests to
   Gradescope. Gives course, name, release, due, late due, submission status, assignment URL.
2. **Gradescope via Canvas** — Canvas assignments whose `external_tool_tag_attributes.url` points at
   gradescope.com (LTI-linked) are tagged as Gradescope assignments (requires Canvas REST API).
   Gradescope assignments that instructors sync to Canvas also show up in the Canvas ICS feed.
3. **Gradescope email notifications** — Gradescope emails submission receipts (listing course,
   assignment title, submission time and link — e.g. University of Reading's
   [description](https://sites.reading.ac.uk/tel-support/2018/09/25/submission-receipts-students-see-staff-access/)).
   Parsed from Gmail/.eml to mark tasks **submitted**. No official template was available to verify
   exact wording, so the parser is pattern-based and labelled heuristic.

None of these is described as a "Gradescope API integration" anywhere in the UI.

---

## 3. Gmail

Docs: [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes),
[sync guide](https://developers.google.com/workspace/gmail/api/guides/sync),
[quota](https://developers.google.com/workspace/gmail/api/reference/quota),
[App audience / testing](https://support.google.com/cloud/answer/15549945),
[API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy).

- **Scopes.** Every general-purpose scope that can read message bodies is **restricted**
  (`gmail.readonly`, `gmail.modify`, `mail.google.com`). `gmail.metadata` is also restricted, cannot
  read bodies, and does not support the `q` search parameter. ⇒ Minimum viable scope:
  `https://www.googleapis.com/auth/gmail.readonly` (read-only). We request nothing else (the address
  comes from `users.getProfile`).
- **Restricted-scope consequences.** Production use requires Google's restricted-scope verification
  and, because data is stored/transmitted server-side, an annual third-party security assessment
  (CASA). Until then the OAuth app stays in **Testing** mode: max **100 test users** listed on the
  consent screen, and test-user authorizations (including refresh tokens) **expire 7 days after
  consent**. Due Reminder detects the resulting `invalid_grant` and shows *Authorization Required*.
- **OAuth endpoints (live discovery document, 2026-11-26)**: auth
  `https://accounts.google.com/o/oauth2/v2/auth`, token `https://oauth2.googleapis.com/token`,
  revoke `https://oauth2.googleapis.com/revoke`. We use `access_type=offline`, `prompt=consent`,
  PKCE (S256) and a signed `state`.
- **Live check**: `GET https://gmail.googleapis.com/gmail/v1/users/me/profile` without a token → `401`.
  Real mailbox access is **Awaiting Credentials** (OAuth client ID/secret from Google Cloud Console +
  the user's consent).
- **Sync design.** Google's sync guide recommends `history.list` for partial sync (records kept "at
  least one week", 404 → full sync). `history.list` cannot filter by query, so using it would mean
  fetching metadata for *every* new message. To honour "don't scan the whole mailbox", Due Reminder
  instead runs `messages.list` with a server-side `q` filter built from the user's monitored
  senders/courses/labels plus `after:<last sync epoch − 1h>` and skips already-processed IDs. Only
  matching messages are fetched (`format=raw`, parsed locally with `mailparser`).
- **Quota**: `messages.list` 5 units, `messages.get` 20 (metadata) / 60 (full/raw), `history.list` 2,
  `getProfile` 1; 6,000 units/min/user, 1.2M/min/project; over-limit = `403 User rate limit
  exceeded` → exponential backoff. A sync is capped at 100 messages.
- **Data minimisation.** We store message ID, thread ID, RFC 822 Message-ID, subject, sender, date
  and the short evidence snippet that produced a task — not full bodies.
- **AI / third-party transfer.** The Limited Use rules permit transfer only "to provide or improve
  user-facing features that are visible and prominent … and only with the user's consent", and the
  Workspace policy prohibits using Workspace data to train non-personalised AI/ML models. ⇒ Gmail
  content is parsed **locally by default**. It is sent to an LLM provider only if (a) the operator
  configured a provider, (b) the user explicitly enabled "Allow AI processing of Gmail content" in
  Privacy settings, and (c) the provider is configured not to train on API data. Otherwise only the
  deterministic parser runs.
- **Offline testing**: `.eml` upload and pasted email text run the exact same parser, so email
  parsing can be tested without Google credentials.

---

## 4. Syllabus PDF

- Text PDFs: [`unpdf`](https://github.com/unjs/unpdf) (serverless build of Mozilla pdf.js) gives
  per-page text items with coordinates → lines and table rows are reconstructed by y/x position, so
  page numbers are kept as evidence.
- Scanned PDFs: if a page has no text layer, it is rendered with pdf.js + `@napi-rs/canvas` and
  OCR'd with the system `tesseract` binary (v5.5.3 verified locally). If tesseract is missing, the
  import reports "scanned PDF — OCR unavailable" instead of guessing.
- Deadline extraction is deterministic (keywords + [`chrono-node`](https://github.com/wanasit/chrono)
  for explicit dates). Behaviour verified on 2026-11-26 with reference Wed 2026-11-25: "next Friday"
  → Fri 2026-12-04, "this Friday" → 2026-11-27, "Nov 20 - 22" → range, but **"Every Sunday" is
  parsed as a past Sunday** and **en-dash ranges are not recognised** — so recurrence, "Week N",
  "Finals Week", TBD, en-dash normalisation and missing-year inference are implemented by Due
  Reminder itself rather than trusted to chrono.
- Year inference uses the academic term (e.g. a "Jan 5" in a Fall syllabus is not silently moved to
  next year; it is flagged). Week numbers use term presets.
- **UCSD 2026–27 term dates** (verified from
  [Blink Academic Calendar 2026–2027](https://blink.ucsd.edu/instructors/resources/academic/calendars/2026.html),
  last updated 2026-10-07): Fall 2026 instruction Thu Sep 24 – Fri Dec 4, finals Sat Dec 5 – Sat Dec 12;
  Winter 2027 instruction Mon Jan 4 – Fri Mar 12, finals Mar 13–20; Spring 2027 instruction Mon Mar 29 –
  Fri Jun 4, finals Jun 5–11. Fall's Thursday start means "Week 0" = Sep 24–25, Week 1 begins Mon Sep 28
  (consistent with DSC 190's "first quiz Friday, October 2" in Week 1).

## 5. Public course websites & GitHub

- Fetching arbitrary URLs is an SSRF risk. The fetcher allows only `http(s)` on ports 80/443,
  resolves DNS itself, rejects private/loopback/link-local/CGNAT/multicast/reserved IPv4/IPv6
  (including IPv4-mapped IPv6), pins the vetted IP for the connection (prevents DNS rebinding),
  follows ≤ 5 redirects re-validating each hop, enforces a 10 s timeout, a 2 MB body cap and a
  content-type allow-list.
- GitHub: `github.com/<o>/<r>` URLs are fetched through the public REST API
  (`GET /repos/{o}/{r}`, `/git/trees/{branch}?recursive=1`, 60 requests/h unauthenticated, optional
  `GITHUB_TOKEN`) and `raw.githubusercontent.com`. Only public content is read.
- Real test case: [`dsc-courses/dsc190-tools-2026-fa`](https://github.com/dsc-courses/dsc190-tools-2026-fa)
  — assignment READMEs contain lines like `**Due**: Tuesday, November 10 at 11:59 PM on Gradescope`
  and the final project `**Due**: Wednesday, December 9 (Late Deadline: Thursday, December 10)`.

## 6. Notifications

- **In-app** notifications: stored in Postgres; always available.
- **Email**: SMTP via [Nodemailer](https://nodemailer.com/) — works with any provider (Gmail SMTP app
  password, SendGrid, Resend SMTP, Mailgun, SES). Verified in tests against a real SMTP server
  (`smtp-server`) and locally with `npm run mail-sink`.
- **Web Push**: standard VAPID Web Push via [`web-push`](https://github.com/web-push-libs/web-push);
  keys generated locally (`npm run keys`), no third-party account needed. Delivery depends on the
  browser's push service.
- **Background execution**: reminders must fire with the page closed, so delivery runs server-side:
  (a) `npm run worker` long-running process, (b) `POST /api/cron/tick` protected by `CRON_SECRET` for
  hosted schedulers (Vercel Cron, Render Cron, GitHub Actions), or (c) an opt-in in-process scheduler
  (`ENABLE_INPROCESS_SCHEDULER=true`) for single-server deployments. All three run the same idempotent
  `tick()`.

## 7. Decisions summary

| Source | V1 mechanism | Status |
|---|---|---|
| Canvas | ICS feed URL or uploaded .ics | Implemented; live feed awaiting user's URL |
| Canvas | REST API (token or OAuth2) | Implemented; UCSD awaiting approval/credentials |
| Gradescope | Direct API | **Unsupported** (no official API; scraping disallowed; needs SSO password) |
| Gradescope | Saved-page/HTML/text import, via Canvas, via email | Implemented |
| Gmail | OAuth2 + Gmail API (`gmail.readonly`) | Implemented; awaiting OAuth client credentials |
| Email files | .eml upload / pasted text | Implemented |
| Syllabus | PDF (text + OCR), pasted text | Implemented |
| Web / GitHub | SSRF-safe fetch + extraction, change detection | Implemented, DSC 190 live-tested |

Detailed live results are kept in [V1_STATUS.md](V1_STATUS.md).
