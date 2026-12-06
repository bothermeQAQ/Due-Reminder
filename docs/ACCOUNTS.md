# Accounts and sign-in (2.0)

How students sign in, how methods link, and what the owner sets up. Code: `src/server/services/sign-in.ts`, `src/server/auth/providers.ts`, `src/server/services/account-email.ts`; iOS: `ios/DueReminder/Core/ProviderAuth.swift`.

## Methods

| Method | Web | iOS | Shown when |
|---|---|---|---|
| Email and password | yes | yes | always |
| Continue with Apple | redirect (`form_post`) | native `SignInWithAppleButton` | `APPLE_*` set (web needs `APPLE_SERVICES_ID`, iOS needs `APPLE_BUNDLE_ID`) |
| Continue with Google | redirect | `ASWebAuthenticationSession` (ephemeral) | `GOOGLE_SIGNIN_*` set; on iOS only next to Apple (Guideline 4.8) |

Google and Apple ask only for identity: Google `openid email profile`, Apple `name email`. They are separate from the Gmail and Canvas data connections, which have their own consent.

## Rules

- **An identity is its provider plus the provider's stable subject (`sub`), never an email.** Signing in with a new identity whose email already belongs to an account is refused (`account_exists`); the student signs in the usual way and adds the method in Settings › Sign-in. Accounts are never merged because emails match.
- **Linking needs proof of both sides:** a signed-in session, plus either a verified account email or a provider that vouches for the same address. One identity per provider per account; an identity can belong to only one account.
- **Removing** a method is refused if it is the last way to sign in (a password counts). Removing Apple revokes Apple's token.
- **New accounts from a provider** need a provider-verified email. Apple's private relay addresses work like any other address; Apple shares the name only on the first authorization, and it is saved then.
- **Security emails** (password changed, method added or removed) go to the account email when email is configured. A failed send never blocks the action.

## Email verification and recovery

- Registration sends a verification link (24 hours, single use, stored as a SHA-256 hash). Unverified accounts keep full access; verification is required to link a provider.
- Forgot password sends a reset link (single use, expiring). Completing a reset also verifies the email, since it proves the student reads that inbox. Responses are identical whether or not an account exists.
- Rate limits: sign-in starts 30 per 10 minutes per IP, verify 20 an hour per IP, resend 3 an hour per account, plus the existing login and reset limits.
- Without email configured, the server refuses these requests with a short message (reset points to the support contact when one is set); nothing pretends to send.

## Protocol details

- **Google (web and iOS):** server-side authorization code flow with PKCE (S256), `state` and `nonce`. The state is stored server-side (10 minutes, single use) and bound to the starting browser by an HttpOnly cookie, which defeats login CSRF. The ID token is verified against Google's JWKS: RS256, issuer, audience, expiry, nonce, `email_verified`. The client secret stays on the server.
- **iOS Google hand-off:** the app sends the S256 of a verifier it keeps. After the callback the server redirects to `duereminder://auth?code=…`; that code is single use, expires in 3 minutes and is worthless without the verifier. In link mode the app's own session must be signed in when it redeems the code.
- **Apple native:** the server issues a single-use nonce (10 minutes); the app passes its SHA-256 to Apple; the server verifies the identity token (Apple JWKS, issuer, audience = bundle ID, expiry, nonce) and exchanges the authorization code for a refresh token, stored encrypted so it can be revoked.
- **Apple web:** `response_mode=form_post` with `state` and `nonce`; the state cookie is `SameSite=None; Secure` because Apple posts cross-site. Audience = Services ID.
- **Hosts:** providers call back on `APP_URL`, so a sign-in that starts on another host is first redirected to `APP_URL`'s host.
- **Deletion:** deleting an account revokes Apple and Canvas grants before the data is removed.

## Compatibility with iOS 1.0 and 1.1

Nothing the 1.0 or 1.1 app calls changed shape. `/api/auth/me` gained fields (`emailVerified`, `hasPassword`); existing accounts keep their passwords and sessions. Migration `0007_auth_identities` only adds tables and columns (tested on populated 1.0 and 1.1 databases).

## Releasing 2.0

- This work is 2.0, on the `dev/2.0` branch. It is not scheduled. 1.2 (`main`) ships without it, and nothing from this branch goes into a 1.x release. Branches and build numbers: [RELEASES.md](RELEASES.md).
- Before 2.0 ships: merge `main` into `dev/2.0`, renumber `0008_auth_identities` after `main`'s newest migration, and give the app the next free build number.
- Drizzle runs only migrations newer than the last one a database ran. 1.1 adds `0006_ai_consent_choice` and `0007_deadline_precision`; 2.0 adds `0008_auth_identities` after them. A migration added to 1.1 or 1.2 goes to `dev/2.0` with the same file and timestamp, and 2.0's must stay newer.
- The production database ran 2.0's sign-in migration early: commit 3cd4b6c, deployed on 2026-12-05 at 22:49 UTC, applied it as `0006_auth_identities` (1796505415149) and then `0007_ai_consent_choice` (1796510612588). Commit 37900dc, deployed on 2026-12-06 at 06:53 UTC, then applied `0007_deadline_precision` (1796538828229). `0008_auth_identities` is the same SQL made safe to repeat, so 2.0 runs it there again without changing anything.
- Deploy and configure the server before submitting the 2.0 app.
- App Store draft. What's New: "Sign in with Apple or Google, and manage your sign-in methods in Settings. Verify your email and reset a forgotten password by email." (keep the email sentence only once Resend is live). Add to the review notes: "Sign in with Apple and Continue with Google are on the sign-in screen; More → Settings → Sign-in lists, adds and removes methods."

## Owner setup

Nothing here is done yet. Secrets go into Render's Environment, never into Git, chat or the app.

### Google (use the existing Google Cloud project; create no new project)

1. Google Cloud Console → the project → **Google Auth Platform → Branding**: app name *Due Reminder*, support email, logo optional, home page `https://due-reminder.onrender.com`, privacy policy `https://due-reminder.onrender.com/privacy`. **Authorized domains:** `due-reminder.onrender.com` (`onrender.com` is a public suffix, so this subdomain counts as its own domain; verify it in Search Console if Google asks).
2. **Data Access:** only `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. Adding `gmail.readonly` here would put sign-in behind Google's restricted-scope verification; Gmail stays a separate, optional connection.
3. **Audience:** External, then **Publish app** (basic scopes need no Google review; check the console's notice before confirming).
4. **Clients → Create client → Web application**, name *Due Reminder sign-in*. Authorized redirect URI: `https://due-reminder.onrender.com/api/auth/google/callback`. No JavaScript origins are needed.
5. Render: `GOOGLE_SIGNIN_CLIENT_ID`, `GOOGLE_SIGNIN_CLIENT_SECRET`.

### Apple (team F2FBJ9ZH8B; bundle ID unchanged)

1. **Identifiers → App IDs → `app.duereminder.ios`** → enable *Sign in with Apple* (primary App ID). This regenerates the provisioning profile; Xcode's automatic signing picks it up. The entitlement is already in `ios/Config/DueReminder.entitlements`.
2. **Identifiers → Services IDs → +**, e.g. `app.duereminder.web`, *Sign in with Apple* → Configure → primary App ID `app.duereminder.ios`; domain `due-reminder.onrender.com`; return URL `https://due-reminder.onrender.com/api/auth/apple/callback`.
3. **Keys → +** → *Sign in with Apple* → primary App ID `app.duereminder.ios` → download the `.p8` once. Note the Key ID.
4. **Private relay email:** Services → *Sign in with Apple for Email Communication* → register the sending domain and `no-reply@` address from [PRODUCTION_INFRASTRUCTURE.md](PRODUCTION_INFRASTRUCTURE.md#email-resend) after Resend verifies it.
5. Render: `APPLE_TEAM_ID` = `F2FBJ9ZH8B`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (the `.p8` contents; newlines may be written as `\n`), `APPLE_BUNDLE_ID` = `app.duereminder.ios`, `APPLE_SERVICES_ID`.

None of these steps involves accepting a new agreement or paying for anything beyond the existing Apple Developer membership; if a console asks for either, stop and decide first.

## Test status

Measured locally: 18 integration tests against mock Google and Apple endpoints (keys generated in the test), plus the host test; live endpoints probed only for redirects and error paths. A real Google or Apple round trip has not run, because no credentials exist yet. After setup, verify on the deployed server: Continue with Google and Apple on web and iOS, link and unlink in Settings, and an Apple private-relay email arriving.
