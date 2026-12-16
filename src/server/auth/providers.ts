/**
 * Google and Apple sign-in, protocol side: configuration, authorization URLs, code exchange, ID token
 * verification and Apple token revocation. Only identity scopes are requested (openid, email, profile /
 * name, email). Every ID token is verified here against the provider's published keys: signature,
 * issuer, audience, expiry and nonce. Client secrets and the Apple private key stay in the server
 * environment; nothing in this file is sent to a browser or the iOS app.
 */
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTPayload } from "jose";
import { createHash } from "node:crypto";

export type SignInProvider = "google" | "apple";

export interface VerifiedIdentity {
  provider: SignInProvider;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  /** Only from the signed Google ID token. */
  hostedDomain?: string;
  isPrivateEmail: boolean;
  name?: string | null;
}

export class ProviderError extends Error {
  constructor(public readonly code: "invalid_token" | "exchange_failed" | "unverified_email") {
    super(`Sign-in provider error: ${code}`);
    this.name = "ProviderError";
  }
}

const ENDPOINTS = {
  googleAuthorize: "https://accounts.google.com/o/oauth2/v2/auth",
  googleToken: "https://oauth2.googleapis.com/token",
  googleJwks: "https://www.googleapis.com/oauth2/v3/certs",
  appleAuthorize: "https://appleid.apple.com/auth/authorize",
  appleToken: "https://appleid.apple.com/auth/token",
  appleRevoke: "https://appleid.apple.com/auth/revoke",
  appleJwks: "https://appleid.apple.com/auth/keys",
};
const endpoints = { ...ENDPOINTS };
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const APPLE_ISSUER = "https://appleid.apple.com";

/** Tests point the provider endpoints at a local mock. Refused outside the test runner. */
export function setProviderEndpointsForTests(overrides: Partial<typeof ENDPOINTS> | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("Provider endpoints can only be overridden in tests.");
  Object.assign(endpoints, ENDPOINTS, overrides ?? {});
  jwks.clear();
}

const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function keySet(url: string) {
  let set = jwks.get(url);
  if (!set) jwks.set(url, (set = createRemoteJWKSet(new URL(url), { timeoutDuration: 10_000, cooldownDuration: 30_000 })));
  return set;
}

function appUrl(): string {
  return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

// ───────────────────────────── Configuration ─────────────────────────────

export interface GoogleSignInConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function googleSignInConfig(): GoogleSignInConfig | null {
  const clientId = process.env.GOOGLE_SIGNIN_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_SIGNIN_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: `${appUrl()}/api/auth/google/callback` };
}

export interface AppleConfig {
  teamId: string;
  keyId: string;
  privateKey: string;
  /** The iOS app's bundle ID: the audience of tokens from the native button. */
  bundleId: string | null;
  /** The Services ID: the audience of tokens from the web flow. */
  servicesId: string | null;
  redirectUri: string;
}

export function appleConfig(): AppleConfig | null {
  const teamId = process.env.APPLE_TEAM_ID?.trim();
  const keyId = process.env.APPLE_KEY_ID?.trim();
  const privateKey = process.env.APPLE_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  const bundleId = process.env.APPLE_BUNDLE_ID?.trim() || null;
  const servicesId = process.env.APPLE_SERVICES_ID?.trim() || null;
  // Revoking tokens when an account is deleted needs the key, so the key is required for both flows.
  if (!teamId || !keyId || !privateKey || (!bundleId && !servicesId)) return null;
  return { teamId, keyId, privateKey, bundleId, servicesId, redirectUri: `${appUrl()}/api/auth/apple/callback` };
}

export function availableProviders() {
  const apple = appleConfig();
  return { google: !!googleSignInConfig(), apple: !!apple?.servicesId, appleNative: !!apple?.bundleId };
}

// ───────────────────────────── Shared helpers ─────────────────────────────

/** Base64url SHA-256, as in PKCE S256. */
export function s256(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

async function postForm(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ProviderError("exchange_failed");
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ProviderError("exchange_failed");
  return data;
}

const truthy = (v: unknown) => v === true || v === "true";

// ───────────────────────────── Google ─────────────────────────────

export function googleAuthorizeUrl(cfg: GoogleSignInConfig, p: { state: string; nonce: string; codeChallenge: string }): string {
  const u = new URL(endpoints.googleAuthorize);
  u.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return u.toString();
}

export async function googleExchangeCode(cfg: GoogleSignInConfig, code: string, codeVerifier: string): Promise<string> {
  const data = await postForm(endpoints.googleToken, {
    grant_type: "authorization_code",
    code,
    code_verifier: codeVerifier,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
  });
  if (typeof data.id_token !== "string") throw new ProviderError("exchange_failed");
  return data.id_token;
}

export async function verifyGoogleIdToken(cfg: GoogleSignInConfig, idToken: string, nonce: string): Promise<VerifiedIdentity> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(idToken, keySet(endpoints.googleJwks), { issuer: GOOGLE_ISSUERS, audience: cfg.clientId, algorithms: ["RS256"], clockTolerance: 60 }));
  } catch {
    throw new ProviderError("invalid_token");
  }
  if (payload.nonce !== nonce || typeof payload.sub !== "string" || !payload.sub) throw new ProviderError("invalid_token");
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : null;
  if (!email || !truthy(payload.email_verified)) throw new ProviderError("unverified_email");
  const hostedDomain = typeof payload.hd === "string" ? payload.hd.trim().toLowerCase() : undefined;
  return { provider: "google", hostedDomain, subject: payload.sub, email, emailVerified: true, isPrivateEmail: false, name: typeof payload.name === "string" ? payload.name.slice(0, 100) : null };
}

// ───────────────────────────── Apple ─────────────────────────────

export function appleAuthorizeUrl(cfg: AppleConfig, p: { state: string; nonce: string }): string {
  const u = new URL(endpoints.appleAuthorize);
  u.search = new URLSearchParams({
    client_id: cfg.servicesId!,
    redirect_uri: cfg.redirectUri,
    response_type: "code id_token",
    response_mode: "form_post",
    scope: "name email",
    state: p.state,
    nonce: p.nonce,
  }).toString();
  return u.toString();
}

/** The short-lived ES256 client secret Apple's token and revoke endpoints require. */
export async function appleClientSecret(cfg: AppleConfig, clientId: string): Promise<string> {
  const key = await importPKCS8(cfg.privateKey, "ES256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: cfg.keyId })
    .setIssuer(cfg.teamId)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .setAudience(APPLE_ISSUER)
    .setSubject(clientId)
    .sign(key);
}

/** Exchange an authorization code for the refresh token kept (encrypted) only to revoke the grant later. */
export async function appleExchangeCode(cfg: AppleConfig, clientId: string, code: string, redirectUri?: string): Promise<{ refreshToken: string | null; idToken: string | null }> {
  const form: Record<string, string> = { grant_type: "authorization_code", code, client_id: clientId, client_secret: await appleClientSecret(cfg, clientId) };
  if (redirectUri) form.redirect_uri = redirectUri;
  const data = await postForm(endpoints.appleToken, form);
  return { refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null, idToken: typeof data.id_token === "string" ? data.id_token : null };
}

/** Best effort: Apple's revoke endpoint; returns whether Apple accepted it. */
export async function appleRevoke(cfg: AppleConfig, clientId: string, refreshToken: string): Promise<boolean> {
  try {
    await postForm(endpoints.appleRevoke, { client_id: clientId, client_secret: await appleClientSecret(cfg, clientId), token: refreshToken, token_type_hint: "refresh_token" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Verify an Apple identity token. `expectedNonce` is what the token must carry: the raw nonce for the
 * web flow, its SHA-256 (hex) for the native button, which hashes it before sending it to Apple.
 */
export async function verifyAppleIdToken(idToken: string, audience: string, expectedNonce: string): Promise<VerifiedIdentity> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(idToken, keySet(endpoints.appleJwks), { issuer: APPLE_ISSUER, audience, algorithms: ["RS256", "ES256"], clockTolerance: 60 }));
  } catch {
    throw new ProviderError("invalid_token");
  }
  if (payload.nonce !== expectedNonce || typeof payload.sub !== "string" || !payload.sub) throw new ProviderError("invalid_token");
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : null;
  // Private relay addresses count as verified; Apple marks managed (school/work) addresses it hasn't verified.
  return { provider: "apple", subject: payload.sub, email, emailVerified: !!email && truthy(payload.email_verified), isPrivateEmail: truthy(payload.is_private_email) };
}
