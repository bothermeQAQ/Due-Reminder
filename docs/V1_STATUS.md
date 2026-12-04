# V1 Status (2026-11-26)

This file is the honest record of what works, what was verified and how, and what is still missing. It is not a plan.

## Summary

| Capability | Implemented | Unit tested | Integration tested | Live verified | Blocked on |
|---|---|---|---|---|---|
| Canvas Calendar Feed (URL) | ✅ | ✅ | ✅ (local HTTP server) | ⚠️ live fetch path verified with a public `.ics` feed; **no real Canvas feed tested** | Your Canvas feed URL |
| Canvas `.ics` upload | ✅ | ✅ | ✅ | ✅ in the running app (sample feed) | — |
| Canvas REST API (token) | ✅ | ✅ | ✅ (mock Canvas: pagination, throttling, 401, Gradescope links, announcements) | ⚠️ only the unauthenticated 401 from `canvas.ucsd.edu` | **Awaiting Approval/Credentials**: whether UCSD lets students create tokens |
| Canvas OAuth2 | ✅ | — | — | ⚠️ `canvas.ucsd.edu/login/oauth2/auth` reachable (401 unknown client) | **Awaiting Approval**: institution developer key |
| Gradescope direct API | — | — | — | — | **Unsupported** (no official student API; no passwords) |
| Gradescope saved page / pasted table | ✅ | ✅ | ✅ (service + review) | ⚠️ structure from the open-source parser, **not checked against a real saved page** | A real saved page from your account |
| Gradescope via Canvas / via email | ✅ | ✅ | ✅ | — | Canvas API / Gmail credentials |
| Gmail OAuth + API sync | ✅ | ✅ | ✅ (mock Google: token refresh, invalid_grant, revoke, incremental) | ⚠️ only the unauthenticated 401 from `gmail.googleapis.com` | **Awaiting Credentials**: Google Cloud OAuth client + your consent |
| `.eml` upload / pasted email | ✅ | ✅ | ✅ | ✅ in the running app | — |
| Syllabus PDF (text) | ✅ | ✅ | ✅ | ✅ in the running app | — |
| Syllabus PDF (scanned → OCR) | ✅ | ✅ | ✅ | ✅ in the running app (tesseract 5.5.3) | tesseract must be installed where deployed |
| Course website / GitHub | ✅ | ✅ | ✅ | ✅ **Live: dsc-courses/dsc190-tools-2026-fa** | — |
| Dedup / change detection / conflicts | ✅ | ✅ | ✅ | ✅ (live DSC 190 data + pasted extension) | — |
| In-app notifications | ✅ | — | ✅ | ✅ | — |
| Email notifications (SMTP) | ✅ | — | ✅ (real SMTP server) | ✅ local SMTP sink, sent by the background worker with no browser open | An SMTP provider for real inboxes |
| Web Push | ✅ | — | — | ❌ not verified with a browser push service | A browser session that allows notifications (and VAPID keys in prod) |
| Background jobs (worker / cron / in-process) | ✅ | — | ✅ | ✅ worker + cron endpoint | A scheduler on the deployment host |
| Optional AI extraction | ✅ | ✅ (guardrails, with a stub client) | — | ❌ not called live | Replaced in V2 by provider-independent semantic extraction, off until a provider is chosen ([AI_PROVIDER_INTEGRATION.md](AI_PROVIDER_INTEGRATION.md)) |
| Demo mode | ✅ | — | ✅ | ✅ | — |
| Deployment / GitHub Pages | ❌ | — | — | — | Your go-ahead (repo stays local and private for now) |

## Live verification log

| Date | Target | Result |
|---|---|---|
| 2026-11-26 | `GET https://canvas.ucsd.edu/api/v1/users/self` (no token) | 401, `WWW-Authenticate: Bearer realm="canvas-lms"`, `X-Rate-Limit-Remaining: 700.0`, `X-Request-Cost` present |
| 2026-11-26 | `GET https://canvas.ucsd.edu/feeds/calendars/user_<invalid>.ics` | 400 (feed route exists) |
| 2026-11-26 | `GET https://canvas.ucsd.edu/login/oauth2/auth?client_id=1…` | 401 (no developer key, as expected) |
| 2026-11-26 | `GET https://gmail.googleapis.com/gmail/v1/users/me/profile` (no token) | 401 |
| 2026-11-26 | Google OpenID discovery | auth/token/revoke endpoints match the implementation |
| 2026-11-26 | `https://www.gradescope.com/robots.txt` | `Disallow: /courses/` (confirms no scraping) |
| 2026-11-26 | GitHub API + raw files for `dsc-courses/dsc190-tools-2026-fa` | 17 course Markdown files read. Extracted Assignment 01 (Tue Oct 6 11:59 PM) … Assignment 08 (Tue Nov 24 11:59 PM) and the Final Project (Wed Dec 9, late Thu Dec 10, no time stated → flagged). The first quiz (Fri Oct 2) was found with low confidence. Prose mentions were ignored. |
| 2026-11-26 | Public Google Calendar `.ics` via the Canvas-feed connect form | Fetched over the internet through the SSRF-safe fetcher; 317 events correctly skipped as non-deadlines; URL stored encrypted |

## Known issues & limitations

1. **Real Canvas, Gmail and Gradescope data has not been seen yet.** Everything is implemented against verified formats (Canvas source code, Google docs, the open-source Gradescope parser), but the first real feed, mailbox or saved page may need parser tuning.
2. Gradescope email templates are heuristic: no official template was available.
3. Gmail in Google *Testing* mode: authorizations expire after 7 days and the app is limited to 100 test users. Production needs Google verification + CASA.
4. Unstructured extraction is rule-based. Unusual syllabus layouts can produce misses or spurious items, which is why they go through Import Review. The optional AI assist has not been exercised against the live API.
5. Recurring rules ("assignments are always due on Tuesday") generate low-confidence series that are unchecked by default.
6. Importing a course website mid-term marks past assignments as overdue because submission status is unknown without Canvas/Gradescope data. There is a "Mark all done" button on the dashboard.
7. Web Push has not been verified end-to-end; the Dockerfile has not been built; nothing is deployed.
8. No password reset, email verification or 2FA; no CSP header (see SECURITY.md).
9. Calendar week view doesn't place items by hour; month view scrolls sideways on phones (list view is the default there).
10. Reminder offsets are per user, not per course or per task.

## What I need from you

1. **Canvas Calendar Feed URL** (Canvas → Calendar → Calendar Feed): to verify with real UCSD data.
2. Whether UCSD lets you create a **Canvas access token**: if yes, a token (it can expire in a few days) to verify the REST adapter.
3. **Google Cloud OAuth client** (steps in [SETUP.md §3](SETUP.md#3-connect-gmail-steps-only-you-can-do-google-cloud-console)) and your consent on the Google screen, to verify Gmail live.
4. A **saved Gradescope course page** (⌘S), to verify the Gradescope import against the real markup.
5. An **SMTP provider** (or Gmail app password) for real-inbox email, and approval to deploy (hosting + Postgres) and to publish the GitHub repo/Pages when you're ready.
6. Optional: an AI provider, if you want AI-assisted extraction evaluated. Since V2 the choice is open ([AI_PROVIDER_INTEGRATION.md](AI_PROVIDER_INTEGRATION.md)).

## Suggested next steps

1. Verify with your real Canvas feed, Gmail and Gradescope page; tune parsers on the results.
2. Deploy (e.g. Render/Fly with managed Postgres + worker), seed the grader account, set up a daily `seed:grader` and the cron.
3. Frontend redesign pass (the API contract in `src/lib/types.ts` / `src/lib/api.ts` is stable).
4. Per-course reminder settings, snooze, calendar export (ICS out), bulk actions on tasks.
5. Password reset / email verification, CSP, Web Push live test.
6. GitHub Pages project page with screenshots (DSC 190 requirement), public repo, `submission.txt`, when you approve.
