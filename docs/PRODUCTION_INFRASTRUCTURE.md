# Production infrastructure (2.0)

Deployment, instance plans, network allowlist and expiry rechecked on 2026-12-15 via Render. Configuration notes and pricing below are historical estimates from December 5 unless otherwise stated. Confirm costs at checkout. No production changes were made.

## Service status

| Item | State | Effect |
|---|---|---|
| Deployed commit | 1.2 (`main`, d41159e), deployed 2026-12-07 UTC | Automatic deploys off. Migration 0008 recorded at deploy. Earlier identity tables already exist (see [ACCOUNTS.md](ACCOUNTS.md#releasing-20)) |
| Web service | Render **Free** (`srv-dc8vb2favr4c73cg5f8g`) | Sleeps after 15 min idle; the first request waits ~1 min; the in-process scheduler stops while asleep, so syncs, reminders and digests run late or not at all |
| Database | Render **Free** Postgres (`dpg-dc8vb16q1p3s73dp3mjg-a`) | Expires **2027-01-02 15:04 PST**; deleted 14 days later with all data; no backups or point-in-time recovery; `ipAllowList: []` (no outside connections) |
| Email | December 15 live password reset page directs students to email support | No reminders by email, no password reset, no verification. Free web services block SMTP ports, but Resend's HTTPS API is not blocked |
| Domain | `due-reminder.onrender.com` only | Email providers can't verify a sender on `onrender.com`; a domain the owner controls is required for email |
| Google / Apple sign-in, Canvas OAuth | Not configured | 2.0 hides these until configured; setup in [ACCOUNTS.md](ACCOUNTS.md) and [CANVAS_OAUTH.md](CANVAS_OAUTH.md) |
| AI | Gemini variables present | Unchanged by 2.0 |

## Recommendation: the smallest reliable setup

| Item | Plan | Monthly cost |
|---|---|---|
| Web service | Render **Starter** (0.5 CPU, 512 MB, always on) | $7.00 |
| Database | Render Postgres **Basic-256mb** (0.1 CPU, 256 MB), 1 GB storage | $6.00 + $0.30 storage = $6.30 |
| Workspace | Hobby | $0 |
| Email | Resend **Free** (3,000 emails a month, 100 a day, one domain) | $0 |
| **Total** | | **$13.30 a month** |
| Domain | Any registrar, e.g. a `.com` (third-party price lists show about $10.50 a year at Cloudflare; check the registrar before buying) | about $0.90 a month |

Render prices are from render.com/pricing as read during this task. Storage can only grow (1 GB, then multiples of 5 GB) and is billed per GB per month. Paid Postgres adds daily logical exports on request and 3-day point-in-time recovery on the Hobby workspace. The always-on web service keeps the in-process scheduler running (`ENABLE_INPROCESS_SCHEDULER=true`, already set), so no separate cron or worker is needed.

Not recommended now: a separate background worker (another $7), larger instances, or Resend Pro ($20). Revisit if more than 100 emails a day are needed (the daily digest alone sends one per opted-in student).

## Database upgrade procedure (owner-authorised only)

Render lets a Free database be upgraded in place to a paid plan; the database is unavailable for a few minutes during the change. Render's docs do not say outright that the connection string survives, so the procedure starts with a full dump that can rebuild the database either way.

**Before 2027-01-02** (after that the database is inaccessible until upgraded, and deleted after 14 days):

1. **Pick a quiet hour.** Announce possible downtime. Pause writes during the final snapshot and cutover if restoring to a new instance.
2. **Allow one IP for the dump.** Dashboard → database → Networking → add the owner's current public IP (`/32`). This is a security setting, so the owner changes it.
3. **Dump everything** from the owner's Mac, using the *external* connection string from the dashboard (never paste it into chat or Git):
   ```bash
   umask 077
   mkdir -p .data/backups
   snapshot=".data/backups/prod-$(date +%Y%m%d-%H%M%S).dump"
   pg_dump --format=custom --no-owner --no-privileges --dbname "${PROD_EXTERNAL_URL:?Set the production external URL first}" -f "$snapshot.partial" &&
     pg_restore --list "$snapshot.partial" >/dev/null &&
     mv "$snapshot.partial" "$snapshot"
   ```
   `.data/` is git-ignored. Keep a second copy offline. The dump holds encrypted secrets; they are readable only with the production `ENCRYPTION_KEY`, which must stay unchanged.
4. **Optional rehearsal:** restore into a local database and compare row counts (`users`, `tasks`, `integrations`, `sessions`):
   ```bash
   createdb -h 127.0.0.1 dr_rehearsal && pg_restore -h 127.0.0.1 --single-transaction --no-owner --no-privileges --dbname dr_rehearsal "${snapshot:?Set the backup path first}"
   ```
5. **Upgrade in place:** Dashboard → database → Change instance type → **Basic-256mb**, storage **1 GB** → confirm.
6. **Verify:** `GET /api/health` returns ok; sign in on iOS and web; the task count matches; `DATABASE_URL` on the web service still matches the database's internal URL (Render links it via `fromDatabase`).
7. **Remove the IP** added in step 2 (also on any failure or cancellation), then take a dashboard export (Recovery → Create export) as the first managed backup.
8. **Upgrade the web service:** Dashboard → service → Change instance type → **Starter**. Check that reminders and syncs run on schedule over the next hour (Notifications page, sync times on Sources).

**If the in-place upgrade fails:** create a new Basic-256mb database in the same region, `pg_restore --no-owner --no-privileges --dbname "$NEW_EXTERNAL_URL" <dump>`, point the web service's `DATABASE_URL` at the new internal URL, redeploy, and verify as in step 6. Migrations are additive, so the running code works with the restored schema.

After the upgrade, update `render.yaml` (`plan: starter`, database `plan: basic-256mb`) so the blueprint matches the dashboard.

## Email (Resend)

Resend's HTTPS API works on every Render plan. 2.0 sends through Resend when `RESEND_API_KEY` and `EMAIL_FROM` are set, otherwise through SMTP if configured, otherwise not at all (features that need email say so or stay hidden).

Owner steps, in order:

1. Buy a domain (see the table above). It is only needed for sending email. Keep `APP_URL` = `https://due-reminder.onrender.com`: both iOS versions are built for that host, and Google, Apple and Canvas call back to `APP_URL`. Moving the app to the new domain later means registering the new callback URLs with each provider and redirecting web pages (not `/api`) from the old host; sign-in starts already move themselves to `APP_URL`'s host.
2. Resend → create an account → Domains → add a sending subdomain such as `mail.<domain>`. Resend shows the records to add at the registrar:
   - **SPF**: `TXT` on `send.mail.<domain>` with `v=spf1 include:amazonses.com ~all`, and an `MX` record on the same name (feedback-smtp, priority 10) — use the exact values Resend displays.
   - **DKIM**: `TXT` on `resend._domainkey.mail.<domain>` with the key Resend displays.
   - **DMARC** (recommended): `TXT` on `_dmarc.<domain>` with `v=DMARC1; p=none;`.
3. When Resend shows the domain as verified, create an API key with **Sending access** for that domain only.
4. Render → service → Environment: `RESEND_API_KEY` (the key), `EMAIL_FROM` = `Due Reminder <no-reply@mail.<domain>>`. Never put the key in Git, chat or the iOS app.
5. Apple's private relay only delivers mail from registered senders: Apple Developer → Certificates, Identifiers & Profiles → Services → Sign in with Apple for Email Communication → add `mail.<domain>` and `no-reply@mail.<domain>` (it checks SPF).
