# Security & Privacy

## Threat model (V1)

Due Reminder holds sensitive things: Canvas feed URLs, which act as bearer secrets, Canvas tokens, Google OAuth refresh tokens, Apple refresh tokens kept for revocation, and course and email-derived data. Since 2.0, Google and Apple identities can open accounts, so account takeover through a provider is in scope. It also fetches attacker-influenced URLs and parses untrusted files (PDF, HTML, email, ICS) that may contain prompt-injection text.

## Controls

| Area | Control | Where |
|---|---|---|
| Authentication | Email + password (scrypt N=2¹⁵, per-user salt, constant-time compare, ≥ 10 chars); 30-day sliding sessions; the cookie holds a random 256-bit token and the DB stores only its SHA-256; `HttpOnly`, `SameSite=Lax`, `Secure` on https | `server/auth/*` |
| Sign in with Google / Apple | Server-side code flow; Google with PKCE (S256); `state` and `nonce` stored server-side (single use, 10 min) and bound to the starting browser by an HttpOnly cookie; ID tokens verified against the provider's JWKS (signature, issuer, audience, expiry, nonce, verified email); identity scopes only (`openid email profile`, Apple `name email`); client secrets and the Apple key stay on the server. iOS: Apple's native button with a server-issued single-use nonce; Google through `ASWebAuthenticationSession`, handing back a 3-minute single-use code that only the app's PKCE verifier redeems | `server/auth/providers.ts`, `services/sign-in.ts`, `api/auth/{google,apple,handoff}`, [ACCOUNTS.md](ACCOUNTS.md) |
| Account linking | Identities are matched by provider subject, never by email; a new identity whose email has an account is refused, not merged; linking needs a session plus a verified account email or the provider vouching for that email; the last sign-in method can't be removed; security emails on password change and method changes | `services/sign-in.ts`, `tests/integration/auth-identities.test.ts` |
| Email verification & recovery | Verification and reset links are random, single use, expiring (24 h / reset window), stored as SHA-256; identical responses whether or not an account exists; a failed send reports a short error, and a failed reset send also deletes its token | `services/account-email.ts`, `services/password-reset.ts` |
| Brute force | Login rate limits per IP (20/10 min) and per email (10/10 min); sign-in starts 30/10 min per IP; verification 20/h per IP, resend 3/h per account; sign-up, upload, connect, sync and demo limits; timing-equalised unknown-email path | `security/rate-limit.ts`, `services/accounts.ts` |
| CSRF | Mutating API requests must come from the app's own origin (`Origin` / `Sec-Fetch-Site` check); OAuth `state` is random, single-use, expires in 10 minutes, and is bound to the signed-in user | `server/http.ts`, `services/integrations.ts` |
| Data isolation | Every user-owned table has `user_id`; every query filters on it; ownership is checked before updates and deletes; tested across users | services, `tests/integration/services.test.ts` |
| Secrets at rest | AES-256-GCM (`ENCRYPTION_KEY`) for feed URLs, Canvas tokens, OAuth tokens and Apple refresh tokens; never returned to clients (the UI shows `canvas.ucsd.edu/feeds/calendars/user_ab…ics`); excluded from data export | `security/crypto.ts`, `services/integrations.ts` |
| Least privilege | Gmail `gmail.readonly` only (no send/modify), server-side search filters, metadata-only message log, no bodies stored; Canvas OAuth limited to six read-only scopes with no submissions, grades or messages ([CANVAS_OAUTH.md](CANVAS_OAUTH.md)); personal access tokens no longer accepted; no Gradescope or SSO credentials ever requested | adapters |
| Revocation & deletion | Disconnect revokes Google and Canvas grants and deletes secrets (optionally the derived tasks); removing Apple sign-in revokes Apple's token; account deletion revokes Canvas and Apple first; "Delete all task data"; "Delete account" (cascade + revoke); JSON export | `services/integrations.ts`, `services/accounts.ts` |
| SSRF | http(s) only, ports 80/443, no URL credentials, DNS resolved server-side, rejects loopback/private/link-local/CGNAT/multicast/reserved and IPv4-mapped IPv6, connection pinned to the vetted IP (no DNS rebinding), every redirect hop re-validated (≤ 5), 10–20 s timeouts, response size caps, content-type allow-lists | `security/safe-fetch.ts`, `tests/unit/safe-fetch.test.ts` |
| Uploads | Extension allow-list (pdf, ics, eml, txt/md, html), size limits (PDF 15 MB, others 5 MB, ≤ 5 files), content sniffing, in-memory parsing, temp OCR files deleted; only a content hash and extracted snippets are kept | `services/uploads.ts`, `api/imports/upload` |
| Untrusted content / prompt injection | HTML is parsed to text with scripts, styles, forms and hidden elements removed; the rule-based extractor has no instruction channel. Semantic extraction (off; no provider integrated) fences source text between random boundary markers and declares it untrusted, gives the model no tools, validates output against a versioned contract, drops items whose quote is not in the source or reads as an instruction, recomputes every date in code, and sends every item through review | `adapters/html.ts`, `intelligence/instructions.ts`, `intelligence/validate.ts`, `tests/unit/semantic.test.ts` |
| AI provider credentials | None configured. When added: server environment only, read inside the adapter, never in logs, the database, the browser bundle or the iOS app; the test-only mock is refused in production | `intelligence/provider.ts`, [AI_PROVIDER_INTEGRATION.md](AI_PROVIDER_INTEGRATION.md) |
| Shared course data | Only public course URLs are shared between students; links that act as keys (tokens, signed URLs, link-shared documents, learning platforms, private hosts) stay private to the student who added them. Private semantic runs belong to one user and are deleted with the account and after 30 days | `intelligence/public-sources.ts`, `intelligence/service.ts`, `tests/integration/shared-sources.test.ts` |
| Output safety | React escaping; external links only for `http(s)` URLs, opened with `rel="noreferrer noopener"`; security headers (`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`); `X-Powered-By` removed | `next.config.ts`, components |
| Cron endpoint | `Authorization: Bearer $CRON_SECRET`, constant-time comparison | `api/cron/tick` |
| Demo isolation | Separate expiring users; cannot connect accounts, send email/push or change passwords | `services/demo.ts`, `demoGuard` |
| Class chats | Access decided on the server for every request from the account's verified email, an approved membership and bans; every request is reviewed by a person; staff roles only from `CHAT_ADMIN_EMAILS` or the `chat:admin` script, and staff routes answer 404 to everyone else; text only, no uploads; deterministic filter, rate limits, reports, blocks, bans stored as keyed fingerprints; no chat text sent to any outside service; `no-store` responses; activity log of staff actions ([CLASS_CHAT.md](CLASS_CHAT.md)) | `server/community/*`, `tests/integration/class-chat*.test.ts` |
| Repository hygiene | `.env*`, `.data/`, uploads, keys and credentials are git-ignored; `.env.example` contains no secrets; test fixtures use fictional data | `.gitignore` |

## Google API Services User Data Policy

- Limited Use: Gmail data is used only to show the student their own deadlines. It is not sold, not used for ads, and not used to train models.
- Transfers to an AI provider happen only if the operator configured one **and** the user turned on the separate "AI processing of Gmail content" consent.
- Humans don't read message content. Only metadata and short evidence snippets are stored.
- Production use of `gmail.readonly` requires Google verification and a security assessment. V1 runs in *Testing* mode (see SETUP §3).

## Known gaps / next steps

- Google, Apple, Resend and Canvas OAuth are tested only against mock servers until real credentials exist.
- No account-level 2FA.
- No Content-Security-Policy header yet (Next.js inline scripts need nonce setup).
- Rate limits are per process and DB-backed; no global WAF.
- Encryption key rotation is not automated.
- The Dockerfile is unverified.
- Class chat enrollment is confirmed by people. The experimental Canvas check has no admission path. Every school, term, course and optional section requires its own manual approval.
