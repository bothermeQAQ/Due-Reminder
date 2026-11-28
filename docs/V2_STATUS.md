# V2.1 independent beta audit

Local baseline e951cb2, tested on November 27, 2026. This preview uses an isolated PostgreSQL database. Access to the existing Postgres.app database prompted for local client authorization, so existing student data was left in place. The earlier local build served an obsolete landing page. A fresh production build now runs on loopback with its scheduler enabled.

## Fixes with observed impact

- Added Fall 2026 source shortcuts for DSC 180A and DSC 190 using the existing import and review workflow. Methodology assignments inside merged cells now use the explicit weekday/time policy when it agrees with the listed date.
- Removed the fictional email time inside the DSC 190 parser exercise and the redundant final-project window from the repository results.
- Corrected compact exam times, separated adjacent PDF exam listings and date rows, and filtered section exercise discussions, exam reviews and relative late-policy prose. Prefer a timed row to a same-title date-only row for the same local date.
- Replaced the outdated screenshot generator. The eight theme/viewport assets referenced by the landing page now come from the running demo.
- Incomplete GitHub fetches no longer count as evidence for removing unseen assignments. Cross-origin redirects discard forwarded request headers, and bodies cannot follow a cross-origin redirect. Push endpoint validation now runs before saving and delivering subscriptions. Generic API errors omit raw database/provider parameters from logs.
- Backup writes publish after pg_dump succeeds. Invalid retention counts cannot prune the archive. Restore uses one transaction. Reviewer seeding replaces only persistent demo accounts, inside a transaction.

## Verification

| Check | Evidence |
|---|---|
| Unit, integration and regression | 149 passed across 18 files, including two independent real PostgreSQL pools, SMTP capture, feed outages, onboarding services, cross-user isolation, scanned sample OCR, date parsing, and five public-course regressions. |
| Production browser | Chrome desktop and mobile emulation, 22 passed. Two mobile keyboard/modifier-only cases intentionally skipped. Covers demo entry, signup, onboarding, task changes and undo, source evidence, review, calendar, quick add and theme persistence. |
| Visual review | Checked Today, Upcoming, All tasks, Calendar, course detail, Sources, Review, Notifications and Settings at 390 and 1440 px in both themes. No horizontal overflow in the measured views. Token contrast check passed. |
| Authoring checks | TypeScript and production build passed. ESLint had zero errors and ten warnings on navigation and the calendar download link. |
| Docker | Built the image locally. Starting before PostgreSQL became ready failed. Starting against the ready database applied migrations, served the landing page and created a demo via HTTP. Configure database readiness and a service restart policy on deployment. |
| Database | Fresh migrations succeeded. pg_dump and a transactional restore into an independent database reproduced 23 users, 156 tasks and zero integrations in the snapshot. Production data and encrypted vendor credentials were outside this restore test. |
| Secrets | Local env, private QA files and PostgreSQL files are excluded from Git. Public screenshots contain fictional courses. External-provider inbox and push delivery remain outstanding. See the November 28 personal Canvas Feed comparison in the coverage report. |

[Public course results](COVERAGE.md) · [Student setup](REAL_ACCOUNT_SETUP.md) · [Reminder conditions](REMINDERS.md).

## Professor preview and deployment

From the landing page, choose **Try the demo**, open Homework 3 to compare its evidence, inspect the change history, open Review, and try the mobile calendar. A persistent reviewer sandbox can be seeded with a distinct email and generated password using npm run seed:grader. The current local reviewer credentials are stored privately outside Git. Keep the professor's demo database separate from student accounts on deployment.

For a remotely accessible preview, use a continuously running Node web service with its in-process scheduler and managed PostgreSQL, or provision the dedicated worker separately. On a platform with sleeping web services, use a separate reliable scheduler. Render's free web service sleeps when idle, blocks common outbound SMTP ports, and its free PostgreSQL expires. Configure HTTPS, origin, secrets, database readiness, backups and the chosen mail channel, then verify the deployed demo, sync and notification delivery from an external device. [Hosting limits](https://render.com/docs/free) · [Background workers](https://render.com/docs/background-workers).

Local demonstrations can proceed now. A professor visiting a shared URL still needs an authorized deployment. The course's grading workflow also requires a reachable project page and application during grading. Publishing, sharing credentials, and final submission are owner decisions. [Official project instructions](https://github.com/dsc-courses/dsc190-tools-2026-fa/blob/main/assignments/final_project/README.md).
