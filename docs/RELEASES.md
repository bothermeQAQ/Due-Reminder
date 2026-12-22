# Versions and branches

| Version | Branch | State |
|---|---|---|
| 1.1 | `release/1.1` | Approved by App Review as iOS 1.1 (7). Fixes only. Its server, commit 37900dc, is the rollback for 1.2. |
| 1.2 | `main` | Built on 1.1: bug fixes, validated AI and syllabus readings added directly with Review for exceptions, the same behaviour on web, iOS and the server, generic AI wording in the product, and AI permission asked for again. No account work. The production server runs its commit d41159e, deployed 2026-12-07. iOS 1.2 (9) was released in the [US App Store](https://apps.apple.com/us/app/due-reminder-class-deadlines/id6842716182) on 2026-12-07. As of December 15, local main includes further fixes that have not been deployed. Fixes only. |
| 2.0 | `dev/2.0` | The next release, iOS 2.0 (10). The fixes first prepared as 1.3 (week-only deadlines in Today and Calendar, onboarding and import feedback, rescheduled exams, saves that fail visibly, rechecked reminders), plus Apple and Google sign-in, email verification and mandatory signup codes for email registration, password reset by email, security emails, sign-in method management and Canvas OAuth ([ACCOUNTS.md](ACCOUNTS.md), [CANVAS_OAUTH.md](CANVAS_OAUTH.md)), class chats with manual review ([CLASS_CHAT.md](CLASS_CHAT.md)), and a first-run tour that can be skipped and replayed from Settings. |

## Rules

- A fix 1.2 needs is made on `main` and merged into `dev/2.0`. A fix 1.1 needs is made on `release/1.1` and merged into `main`.
- Nothing from `dev/2.0` goes into `main` or a release branch until 2.0 ships; then `main` moves to 2.0.
- Until then, deploy production only from `main` or a `release/1.x` branch.
- One server serves every installed app: no response field is removed, retyped or made optional, so a 2.0 server keeps 1.0, 1.1 and 1.2 apps working. New data goes only to clients that ask for it (the dashboard's `windows` needs `?windows=1`). Files and pasted text are routed only for apps that send `route`; the 1.0 and 1.1 apps still get one review.
- iOS build numbers only rise. 1.1 is build 7; build 8 was set aside while the account work was called 1.2. 1.2 is build 9. 2.0 is build 10.
- Migrations: production ran 2.0's sign-in migration early (`0006_auth_identities`), then the AI consent and deadline precision migrations, then `0008_optional_work_and_ai_notice` (1796589955514) at the 1.2 deploy, its newest. Drizzle runs only migrations newer than a database's newest, so each new one is stamped after the last. 2.0 adds `0009_signup_codes`, `0010_auth_identities`, `0011_class_chat` and `0012_chat_sections`. The second repeats the early sign-in SQL safely. The third adds chat tables and the fourth adds a nullable section to rooms. Existing rooms keep their keys.
- December 15 update: 2.0 always verifies email signup before creating a user. Test real delivery before rollout. Older apps retain sign-in and use the website for new accounts. The earlier December 15 audit predates this change.
- December 16 local update. Both branches now refresh queued digests and omit countdowns for date-only tasks. The 2.0 server checks reminder recipients against the verified account and its verified linked addresses before sending. An obsolete preference pauses email until the student chooses a verified inbox. Keep production email off on 1.2, which lacks this verification flow.
- The 2.0 search pages use the public HTTPS origin in `APP_URL`. Check `/robots.txt`, `/sitemap.xml`, `/guides/canvas-and-syllabus` and the offline worksheet after deployment.
- Rollback from 1.2: deploy 37900dc. 1.1 runs no migration there and ignores the two added columns; this was rehearsed on a database with production's migration history. Rollback from 2.0: deploy d41159e, which ignores the added tables. The free database has no backups.
