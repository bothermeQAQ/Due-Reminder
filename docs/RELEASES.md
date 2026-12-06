# Versions and branches

| Version | Branch | State |
|---|---|---|
| 1.1 | `release/1.1` | Approved by App Review as iOS 1.1 (7). The production server runs its commit 37900dc. Fixes only. |
| 1.2 | `main` | In development from 1.1: bug fixes, validated AI and syllabus readings added directly, the same behaviour on web, iOS and the server, and generic AI wording in the product. No account work. |
| 2.0 | `dev/2.0` | Not scheduled. Apple and Google sign-in, email verification, password reset by email, account security emails, sign-in method management and Canvas OAuth ([ACCOUNTS.md](ACCOUNTS.md), [CANVAS_OAUTH.md](CANVAS_OAUTH.md)). |

## Rules

- 1.x work lands on `main`. A fix 1.1 needs is made on `release/1.1` and merged into `main`.
- Nothing from `dev/2.0` is merged or cherry-picked into `main` or a release branch. `dev/2.0` takes 1.x work by merging `main` into it.
- Deploy production only from `main` or a `release/1.x` branch, never from `dev/2.0`.
- One server serves every installed app: a 1.2 server keeps 1.0 and 1.1 apps working (no response field removed, retyped or made optional), and a 2.0 server keeps every 1.x app working.
- iOS build numbers only rise. 1.1 is build 7; build 8 was used while the account work was called 1.2. 1.2 is build 9. 2.0 takes the next free number when it is uploaded.
- Migrations: the production database ran 2.0's sign-in migration early (as `0006_auth_identities`), then `0007_ai_consent_choice` and `0007_deadline_precision` (1796538828229); see [ACCOUNTS.md](ACCOUNTS.md#releasing-20). Those tables are unused by 1.x. A new 1.x migration must be newer than 1796538828229, and `dev/2.0` renumbers its repeat-safe `0008_auth_identities` after `main`'s newest migration before it ships.
