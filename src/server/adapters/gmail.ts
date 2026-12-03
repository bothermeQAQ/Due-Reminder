/**
 * Gmail API adapter (OAuth 2.0 web flow + PKCE, read-only scope).
 *
 * Scope: https://www.googleapis.com/auth/gmail.readonly — the narrowest scope that can search
 * (`q`) and read message bodies; it is a Google "restricted" scope (see INTEGRATION_RESEARCH.md).
 * Only messages matching the user's filters are fetched; bodies are parsed in memory and not stored.
 */
import { createHash, randomBytes } from "node:crypto";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

const AUTH_URL = () => process.env.GOOGLE_OAUTH_AUTH_URL ?? "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = () => process.env.GOOGLE_OAUTH_TOKEN_URL ?? "https://oauth2.googleapis.com/token";
const REVOKE_URL = () => process.env.GOOGLE_OAUTH_REVOKE_URL ?? "https://oauth2.googleapis.com/revoke";
const API_BASE = () => process.env.GMAIL_API_BASE ?? "https://gmail.googleapis.com";

export class GmailAuthError extends Error {
  constructor(m: string) {
    super(m);
    this.name = "GmailAuthError";
  }
}
export class GmailApiError extends Error {
  constructor(
    m: string,
    public status?: number,
  ) {
    super(m);
    this.name = "GmailApiError";
  }
}

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function googleOAuthConfig(): GoogleOAuthConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI ?? `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/api/integrations/gmail/callback`;
  return { clientId, clientSecret, redirectUri };
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function gmailAuthorizeUrl(cfg: GoogleOAuthConfig, state: string, codeChallenge: string, loginHint?: string): string {
  const u = new URL(AUTH_URL());
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", cfg.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GMAIL_SCOPE);
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (loginHint) u.searchParams.set("login_hint", loginHint);
  return u.toString();
}

export interface GmailTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<GmailTokens> {
  const res = await fetch(TOKEN_URL(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    if (json.error === "invalid_grant") throw new GmailAuthError("Google authorization expired or was revoked (invalid_grant). Reconnect Gmail.");
    throw new GmailApiError(`Google token endpoint error: ${json.error ?? res.status} ${json.error_description ?? ""}`.trim(), res.status);
  }
  return { accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000, scope: json.scope };
}

export async function exchangeGmailCode(cfg: GoogleOAuthConfig, code: string, verifier: string): Promise<GmailTokens> {
  const t = await tokenRequest({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: "authorization_code", code_verifier: verifier });
  if (t.scope && !t.scope.split(" ").includes(GMAIL_SCOPE)) throw new GmailAuthError("Gmail read-only permission was not granted on the consent screen.");
  return t;
}

export async function refreshGmailToken(cfg: GoogleOAuthConfig, refreshToken: string): Promise<GmailTokens> {
  const t = await tokenRequest({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" });
  return { ...t, refreshToken: t.refreshToken ?? refreshToken };
}

export async function revokeGoogleToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(REVOKE_URL(), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface GmailFilters {
  senders: string[];
  courses: string[];
  labels: string[];
  lookbackDays: number;
  /** Also match academic keywords from .edu senders (due, deadline, exam…). */
  keywords: boolean;
}

export const DEFAULT_GMAIL_FILTERS: GmailFilters = {
  senders: ["instructure.com", "gradescope.com", "gradescopemail.com", "edstem.org", "piazza.com", "campuswire.com"],
  courses: [],
  labels: [],
  lookbackDays: 30,
  // Off by default (audit E3): keyword matching on any .edu sender pulls in unrelated mail.
  keywords: false,
};

const quoteTerm = (s: string) => (/[\s()"]/.test(s) ? `"${s.replace(/"/g, "")}"` : s);

/** Build a Gmail search query (server-side filtering — we never list the whole mailbox). */
export function buildGmailQuery(f: GmailFilters, afterEpochSeconds: number): string {
  const parts: string[] = [];
  for (const s of f.senders.filter(Boolean)) parts.push(`from:${quoteTerm(s.trim())}`);
  for (const c of f.courses.filter(Boolean)) {
    const compact = c.replace(/\s+/g, "");
    parts.push(quoteTerm(c.trim()));
    if (compact !== c.trim()) parts.push(compact);
  }
  if (f.keywords) parts.push("(from:edu {due deadline extension extended postponed exam midterm quiz})");
  if (parts.length === 0) throw new Error("Choose at least one sender, course or keyword filter.");
  let q = `{${parts.join(" ")}}`;
  if (f.labels.length) q += ` {${f.labels.map((l) => `label:${quoteTerm(l.replace(/\s+/g, "-"))}`).join(" ")}}`;
  q += ` after:${Math.floor(afterEpochSeconds)} -in:spam -in:trash -in:chats`;
  return q;
}

export function gmailWebLink(rfcMessageId: string | null, gmailId: string): string {
  if (rfcMessageId) return `https://mail.google.com/mail/u/0/#search/rfc822msgid%3A${encodeURIComponent(rfcMessageId.replace(/^<|>$/g, ""))}`;
  return `https://mail.google.com/mail/u/0/#all/${gmailId}`;
}

export class GmailClient {
  public calls = 0;
  constructor(
    private getToken: () => Promise<string>,
    private onUnauthorized: () => Promise<string | null>,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async req<T>(path: string, params: Record<string, string | number | undefined> = {}, attempt = 0, retried = false): Promise<T> {
    const u = new URL(path, API_BASE());
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
    const token = await this.getToken();
    this.calls++;
    const res = await fetch(u, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 401) {
      if (!retried) {
        const fresh = await this.onUnauthorized();
        if (fresh) return this.req<T>(path, params, attempt, true);
      }
      throw new GmailAuthError("Gmail access token rejected — reconnect Gmail.");
    }
    if (res.status === 429 || (res.status === 403 && /rate ?limit/i.test(await res.clone().text()))) {
      if (attempt >= 4) throw new GmailApiError("Gmail rate limit exceeded; will retry later.", res.status);
      await this.sleep(Math.min(32_000, 1000 * 2 ** attempt + Math.floor(Math.random() * 300)));
      return this.req<T>(path, params, attempt + 1, retried);
    }
    if (res.status === 403) {
      const body = await res.text();
      if (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(body)) throw new GmailAuthError("Gmail permission missing — reconnect and allow read-only access.");
      throw new GmailApiError(`Gmail API 403: ${body.slice(0, 200)}`, 403);
    }
    if (res.status >= 500 && attempt < 2) {
      await this.sleep(1500 * (attempt + 1));
      return this.req<T>(path, params, attempt + 1, retried);
    }
    if (!res.ok) throw new GmailApiError(`Gmail API error ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  getProfile() {
    return this.req<{ emailAddress: string; messagesTotal?: number; historyId?: string }>("/gmail/v1/users/me/profile");
  }

  listLabels() {
    return this.req<{ labels?: Array<{ id: string; name: string; type: string }> }>("/gmail/v1/users/me/labels");
  }

  async listMessageIds(q: string, max = 100): Promise<Array<{ id: string; threadId: string }>> {
    const out: Array<{ id: string; threadId: string }> = [];
    let pageToken: string | undefined;
    do {
      const page = await this.req<{ messages?: Array<{ id: string; threadId: string }>; nextPageToken?: string }>("/gmail/v1/users/me/messages", {
        q,
        maxResults: Math.min(500, max - out.length), // Gmail's page maximum
        pageToken,
      });
      out.push(...(page.messages ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken && out.length < max);
    return out;
  }

  getRaw(id: string) {
    return this.req<{ id: string; threadId: string; raw: string; internalDate?: string; labelIds?: string[] }>(`/gmail/v1/users/me/messages/${encodeURIComponent(id)}`, { format: "raw" });
  }
}
