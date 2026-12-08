# Versions and branches

| Version | Branch | State |
|---|---|---|
| 1.1 | `release/1.1` | Approved by App Review as iOS 1.1 (7). Fixes only. Its server, commit 37900dc, is the rollback for 1.2. |
| 1.2 | `d41159e` | Built on 1.1: bug fixes, validated AI and syllabus readings added directly with Review for exceptions, the same behaviour on web, iOS and the server, generic AI wording in the product, and AI permission asked for again (one answer counts on web and iOS). No account work. The production server runs its commit d41159e, deployed 2026-12-07. iOS 1.2 (9) was uploaded to App Store Connect on 2026-12-06. |
| 1.3 | `main` | Local release candidate, iOS 1.3 (10). Week-only deadlines, onboarding and import feedback, opt-in deployment of email signup codes and Resend delivery. |
| 2.0 | `dev/2.0` | Not scheduled. Apple and Google sign-in, email verification, password reset by email, account security emails, sign-in method management and Canvas OAuth, documented in `docs/ACCOUNTS.md` and `docs/CANVAS_OAUTH.md` on that branch. |

## Rules

- 1.x work lands on `main`. A fix 1.1 needs is made on `release/1.1` and merged into `main`.
- Nothing from `dev/2.0` is merged or cherry-picked into `main` or a release branch. `dev/2.0` takes 1.x work by merging `main` into it.
- Deploy production only from `main` or a `release/1.x` branch, never from `dev/2.0`.
- One server serves every installed app: a 1.2 server keeps 1.0 and 1.1 apps working (no response field removed, retyped or made optional), and a 2.0 server keeps every 1.x app working. Files and pasted text are routed only for apps that send `route`; the 1.0 and 1.1 apps still get one review.
- iOS build numbers only rise. 1.1 is build 7; build 8 was used while the account work was called 1.2. 1.2 is build 9. 1.3 is build 10. 2.0 takes the next free number when it is uploaded.
- 1.1 already offers "Forgot password?" by email when the server can send email, and otherwise points to the support address. That stays as approved; the 2.0 account work doesn't come with it.
- Migrations: the production database ran 2.0's sign-in migration early (`0006_auth_identities` on that branch), then the AI consent and deadline precision migrations, newest 1796538828229 (`0007_deadline_precision`). The sign-in tables are unused by 1.x. `main` adds `0008_optional_work_and_ai_notice` (1796589955514, additive), which ran at the 1.2 deploy and is now production's newest. A new 1.x migration must be newer than that, and `dev/2.0` renumbers its repeat-safe sign-in migration after `main`'s newest before it ships.
- 1.3 adds `0009_signup_codes`. It preserves existing accounts and reuses the nullable email verification timestamp if already present. Enable signup codes after the 1.3 clients and mail are ready. Earlier clients can still sign in, and can register on the website once codes are required.
- Rollback from 1.2: deploy 37900dc. 1.1 runs no migration there and ignores the two added columns; this was rehearsed on a database with production's migration history. The free database has no backups.
