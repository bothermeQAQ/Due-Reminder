# Security & Privacy

## Threat model (V1)

Due Reminder holds sensitive things: Canvas feed URLs, which act as bearer secrets, Canvas tokens, Google OAuth refresh tokens, and course and email-derived data. It also fetches attacker-influenced URLs and parses untrusted files (PDF, HTML, email, ICS) that may contain prompt-injection text.

## Controls

| Area | Control | Where |
|---|---|---|
| Authentication | Email + password (scrypt N=2¹⁵, per-user salt, constant-time compare, ≥ 10 chars); 30-day sliding sessions; the cookie holds a random 256-bit token and the DB stores only its SHA-256; `HttpOnly`, `SameSite=Lax`, `Secure` on https | `server/auth/*` |
| Brute force | Login rate limits per IP (20/10 min) and per email (10/10 min); sign-up, upload, connect, sync and demo limits; timing-equalised unknown-email path | `security/rate-limit.ts`, `services/accounts.ts` |
| CSRF | Mutating API requests must come from the app's own origin (`Origin` / `Sec-Fetch-Site` check); OAuth `state` is random, single-use, expires in 10 minutes, and is bound to the signed-in user | `server/http.ts`, `services/integrations.ts` |
| Data isolation | Every user-owned table has `user_id`; every query filters on it; ownership is checked before updates and deletes; tested across users | services, `tests/integration/services.test.ts` |
| Secrets at rest | AES-256-GCM (`ENCRYPTION_KEY`) for feed URLs, Canvas tokens and OAuth tokens; never returned to clients (the UI shows `canvas.ucsd.edu/feeds/calendars/user_ab…ics`); excluded from data export | `security/crypto.ts`, `services/integrations.ts` |
| Least privilege | Gmail `gmail.readonly` only (no send/modify), server-side search filters, metadata-only message log, no bodies stored; Canvas read-only GETs; no Gradescope or SSO credentials ever requested | adapters |
| Revocation & deletion | Disconnect revokes Google grants and deletes secrets (optionally the derived tasks); "Delete all task data"; "Delete account" (cascade + revoke); JSON export | `services/integrations.ts`, `services/accounts.ts` |
| SSRF | http(s) only, ports 80/443, no URL credentials, DNS resolved server-side, rejects loopback/private/link-local/CGNAT/multicast/reserved and IPv4-mapped IPv6, connection pinned to the vetted IP (no DNS rebinding), every redirect hop re-validated (≤ 5), 10–20 s timeouts, response size caps, content-type allow-lists | `security/safe-fetch.ts`, `tests/unit/safe-fetch.test.ts` |
| Uploads | Extension allow-list (pdf, ics, eml, txt/md, html), size limits (PDF 15 MB, others 5 MB, ≤ 5 files), content sniffing, in-memory parsing, temp OCR files deleted; only a content hash and extracted snippets are kept | `services/uploads.ts`, `api/imports/upload` |
| Untrusted content / prompt injection | HTML is parsed to text with scripts, styles, forms and hidden elements removed; the rule-based extractor has no instruction channel; the optional LLM sees content as a document block, its system prompt forbids following embedded instructions, output is schema-constrained, every item must quote verbatim evidence from the source, dates are re-parsed deterministically, and AI items always go through human review | `adapters/html.ts`, `ai/extract-ai.ts`, `tests/unit/ai.test.ts` |
| Output safety | React escaping; external links only for `http(s)` URLs, opened with `rel="noreferrer noopener"`; security headers (`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`); `X-Powered-By` removed | `next.config.ts`, components |
| Cron endpoint | `Authorization: Bearer $CRON_SECRET`, constant-time comparison | `api/cron/tick` |
| Demo isolation | Separate expiring users; cannot connect accounts, send email/push or change passwords | `services/demo.ts`, `demoGuard` |
| Repository hygiene | `.env*`, `.data/`, uploads, keys and credentials are git-ignored; `.env.example` contains no secrets; test fixtures use fictional data | `.gitignore` |

## Google API Services User Data Policy

- Limited Use: Gmail data is used only to show the student their own deadlines. It is not sold, not used for ads, and not used to train models.
- Transfers to an AI provider happen only if the operator configured one **and** the user turned on the separate "AI processing of Gmail content" consent.
- Humans don't read message content. Only metadata and short evidence snippets are stored.
- Production use of `gmail.readonly` requires Google verification and a security assessment. V1 runs in *Testing* mode (see SETUP §3).

## Known gaps / next steps

- No email verification or password-reset flow yet (password change exists).
- No account-level 2FA.
- No Content-Security-Policy header yet (Next.js inline scripts need nonce setup).
- Rate limits are per process and DB-backed; no global WAF.
- Encryption key rotation is not automated.
- The Dockerfile is unverified.
