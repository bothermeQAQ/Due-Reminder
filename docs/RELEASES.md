# Versions and branches

| Version | Branch | State |
|---|---|---|
| 1.1 | `release/1.1` | Approved by App Review as iOS 1.1 (7). The production server runs its commit 37900dc. Fixes only. |
| 1.2 | `main` | In development from 1.1: bug fixes, validated AI and syllabus readings added directly with Review for exceptions, the same behaviour on web, iOS and the server, generic AI wording in the product, and AI permission asked for again (one answer counts on web and iOS). No account work. iOS 1.2 (9). |
| 2.0 | `dev/2.0` | Not scheduled. Apple and Google sign-in, email verification, password reset by email, account security emails, sign-in method management and Canvas OAuth, documented in `docs/ACCOUNTS.md` and `docs/CANVAS_OAUTH.md` on that branch. |

## Rules

- 1.x work lands on `main`. A fix 1.1 needs is made on `release/1.1` and merged into `main`.
- Nothing from `dev/2.0` is merged or cherry-picked into `main` or a release branch. `dev/2.0` takes 1.x work by merging `main` into it.
- Deploy production only from `main` or a `release/1.x` branch, never from `dev/2.0`.
- One server serves every installed app: a 1.2 server keeps 1.0 and 1.1 apps working (no response field removed, retyped or made optional), and a 2.0 server keeps every 1.x app working. Files and pasted text are routed only for apps that send `route`; the 1.0 and 1.1 apps still get one review.
- iOS build numbers only rise. 1.1 is build 7; build 8 was used while the account work was called 1.2. 1.2 is build 9. 2.0 takes the next free number when it is uploaded.
- 1.1 already offers "Forgot password?" by email when the server can send email, and otherwise points to the support address. That stays as approved; the 2.0 account work doesn't come with it.
- Migrations: the production database ran 2.0's sign-in migration early (`0006_auth_identities` on that branch), then the AI consent and deadline precision migrations, newest 1796538828229 (`0007_deadline_precision`). The sign-in tables are unused by 1.x. `main` adds `0008_optional_work_and_ai_notice` (1796589955514, additive), which runs at the 1.2 deploy. A new 1.x migration must be newer than that, and `dev/2.0` renumbers its repeat-safe sign-in migration after `main`'s newest before it ships.
