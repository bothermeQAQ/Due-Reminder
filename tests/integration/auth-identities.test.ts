/**
 * 2.0 accounts: Google and Apple sign-in, linking, unlinking, deletion, email verification and reset.
 * Providers, Resend and their keys are local mocks (a JWKS, token, revoke and email endpoint signed
 * with keys generated here). Nothing in this file talks to Google, Apple or Resend.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { exportJWK, exportPKCS8, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { createTestDb, createUser } from "../helpers/db";
import { json, startMockServer } from "../helpers/mock-server";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { googleSignInConfig, s256, setProviderEndpointsForTests, verifyAppleIdToken, verifyGoogleIdToken } from "../../src/server/auth/providers";
import {
  consumeAppleNonce,
  consumeFlow,
  consumeHandoff,
  createHandoff,
  issueAppleNonce,
  linkIdentity,
  signInMethods,
  signInWithIdentity,
  startFlow,
  unlinkIdentity,
} from "../../src/server/services/sign-in";
import { sendVerificationEmail, verifyEmail } from "../../src/server/services/account-email";
import { requestPasswordReset, resetPassword } from "../../src/server/services/password-reset";
import { changePassword, deleteAccount, exportData, login, signup } from "../../src/server/services/accounts";
import { hashPassword } from "../../src/server/auth/password";
import { resetEmailTransport } from "../../src/server/notifications/channels";
import { reminderRecipients } from "../../src/server/notifications/recipients";
import { updateSettings } from "../../src/server/services/settings";
import { sha256 } from "../../src/server/security/crypto";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>>;
let signingKey: CryptoKey;
let strangerKey: CryptoKey;
const emails: Array<{ to: string; subject: string; text: string; auth: string | undefined }> = [];
let emailStatus = 200;
const revoked: string[] = [];
const ENV_KEYS = ["SIGNUP_AUDIENCE", "SCHOOL_EMAIL_DOMAINS", "GOOGLE_SIGNIN_CLIENT_ID", "GOOGLE_SIGNIN_CLIENT_SECRET", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY", "APPLE_BUNDLE_ID", "APPLE_SERVICES_ID", "RESEND_API_KEY", "RESEND_API_URL", "EMAIL_FROM"];
const savedEnv: Record<string, string | undefined> = {};

const GOOGLE_AUD = "test-client.apps.googleusercontent.com";
const BUNDLE = "app.duereminder.ios";

async function googleToken(claims: Record<string, unknown>, opts: { key?: CryptoKey; aud?: string; iss?: string; exp?: number } = {}) {
  return new SignJWT({ email_verified: true, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: opts.key === strangerKey ? "stranger" : "k1" })
    .setIssuer(opts.iss ?? "https://accounts.google.com")
    .setAudience(opts.aud ?? GOOGLE_AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? Math.floor(Date.now() / 1000) + 600)
    .sign(opts.key ?? signingKey);
}

async function appleToken(claims: Record<string, unknown>, opts: { aud?: string } = {}) {
  return new SignJWT({ email_verified: "true", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer("https://appleid.apple.com")
    .setAudience(opts.aud ?? BUNDLE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
    .sign(signingKey);
}

const google = (sub: string, email: string, verified = true) => ({ provider: "google" as const, hostedDomain: email.split("@")[1], subject: sub, email, emailVerified: verified, isPrivateEmail: false, name: "Test Student" });
const apple = (sub: string, email: string | null, isPrivateEmail = false) => ({ provider: "apple" as const, subject: sub, email, emailVerified: !!email, isPrivateEmail });

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  ({ db, close } = await createTestDb());
  const pair = await generateKeyPair("RS256", { extractable: true });
  signingKey = pair.privateKey;
  strangerKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const appleKey = await generateKeyPair("ES256", { extractable: true });
  srv = await startMockServer(async (req, res, body) => {
    const p = new URL(req.url!, "http://x").pathname;
    if (p === "/jwks") return json(res, 200, { keys: [jwk] });
    if (p === "/apple/token") {
      const f = new URLSearchParams(body);
      if (f.get("code") === "bad") return json(res, 400, { error: "invalid_grant" });
      return json(res, 200, { refresh_token: `rt-${f.get("code")}`, access_token: "at", id_token: "x" });
    }
    if (p === "/apple/revoke") {
      revoked.push(new URLSearchParams(body).get("token") ?? "");
      return json(res, 200, {});
    }
    if (p === "/emails") {
      const m = JSON.parse(body) as { to: string[]; subject: string; text: string };
      if (emailStatus !== 200) return json(res, emailStatus, { message: "provider error" });
      emails.push({ to: m.to[0], subject: m.subject, text: m.text, auth: req.headers.authorization });
      return json(res, 200, { id: `msg-${emails.length}` });
    }
    json(res, 404, {});
  });
  setProviderEndpointsForTests({ googleJwks: `${srv.url}/jwks`, appleJwks: `${srv.url}/jwks`, appleToken: `${srv.url}/apple/token`, appleRevoke: `${srv.url}/apple/revoke` });
  Object.assign(process.env, {
    GOOGLE_SIGNIN_CLIENT_ID: GOOGLE_AUD,
    GOOGLE_SIGNIN_CLIENT_SECRET: "test-secret",
    APPLE_TEAM_ID: "TEAMID1234",
    APPLE_KEY_ID: "KEYID12345",
    APPLE_PRIVATE_KEY: await exportPKCS8(appleKey.privateKey),
    APPLE_BUNDLE_ID: BUNDLE,
    APPLE_SERVICES_ID: "app.duereminder.web",
    RESEND_API_KEY: "re_test_key",
    RESEND_API_URL: srv.url,
    EMAIL_FROM: "Due Reminder <no-reply@mail.example.test>",
  });
  resetEmailTransport();
});

afterAll(async () => {
  setProviderEndpointsForTests(null);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetEmailTransport();
  await srv.close();
  await close();
});

beforeEach(() => {
  process.env.SIGNUP_AUDIENCE = "verified";
  delete process.env.SCHOOL_EMAIL_DOMAINS;
  emailStatus = 200;
});

describe("ID token verification (mock provider keys)", () => {
  it("accepts a Google token with the right signature, issuer, audience, expiry and nonce", async () => {
    const cfg = googleSignInConfig()!;
    const id = await verifyGoogleIdToken(cfg, await googleToken({ sub: "g-1", email: "Student@Example.edu", nonce: "n1" }), "n1");
    expect(id).toMatchObject({ provider: "google", subject: "g-1", email: "student@example.edu", emailVerified: true });
  });

  it("rejects a forged, misdirected, expired, replayed or unverified Google token", async () => {
    const cfg = googleSignInConfig()!;
    const claims = { sub: "g-1", email: "s@example.edu", nonce: "n1" };
    await expect(verifyGoogleIdToken(cfg, await googleToken(claims, { key: strangerKey }), "n1")).rejects.toMatchObject({ code: "invalid_token" });
    await expect(verifyGoogleIdToken(cfg, await googleToken(claims, { aud: "someone-else" }), "n1")).rejects.toMatchObject({ code: "invalid_token" });
    await expect(verifyGoogleIdToken(cfg, await googleToken(claims, { iss: "https://evil.example" }), "n1")).rejects.toMatchObject({ code: "invalid_token" });
    await expect(verifyGoogleIdToken(cfg, await googleToken(claims, { exp: Math.floor(Date.now() / 1000) - 3600 }), "n1")).rejects.toMatchObject({ code: "invalid_token" });
    await expect(verifyGoogleIdToken(cfg, await googleToken(claims), "another-nonce")).rejects.toMatchObject({ code: "invalid_token" });
    await expect(verifyGoogleIdToken(cfg, await googleToken({ ...claims, email_verified: false }), "n1")).rejects.toMatchObject({ code: "unverified_email" });
  });

  it("checks an Apple token's audience and the hashed nonce the native button sends", async () => {
    const raw = "raw-nonce-value-1234";
    const token = await appleToken({ sub: "a-1", email: "abc@privaterelay.appleid.com", is_private_email: "true", nonce: sha256(raw) });
    expect(await verifyAppleIdToken(token, BUNDLE, sha256(raw))).toMatchObject({ subject: "a-1", isPrivateEmail: true, emailVerified: true });
    await expect(verifyAppleIdToken(token, "app.duereminder.web", sha256(raw))).rejects.toMatchObject({ code: "invalid_token" });
    await expect(verifyAppleIdToken(token, BUNDLE, raw)).rejects.toMatchObject({ code: "invalid_token" });
  });
});

describe("flow state, nonces and the iOS hand-off", () => {
  it("uses each state once, only for its provider and only before it expires", async () => {
    const { state } = await startFlow(db, "google", { mode: "login", client: "web" }, { codeVerifier: "v" });
    await expect(consumeFlow(db, "apple", state)).rejects.toMatchObject({ code: "invalid_state" });
    const fresh = await startFlow(db, "google", { mode: "login", client: "web" });
    expect((await consumeFlow(db, "google", fresh.state)).data.mode).toBe("login");
    await expect(consumeFlow(db, "google", fresh.state)).rejects.toMatchObject({ code: "invalid_state" });
    const old = await startFlow(db, "google", { mode: "login", client: "web" });
    await db.update(s.oauthStates).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(s.oauthStates.state, old.state));
    await expect(consumeFlow(db, "google", old.state)).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("issues single-use Apple nonces", async () => {
    const n = await issueAppleNonce(db, null);
    expect((await consumeAppleNonce(db, n)).userId).toBeNull();
    await expect(consumeAppleNonce(db, n)).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("only releases a hand-off to the app holding the verifier, once", async () => {
    const verifier = "v".repeat(20) + "-the-app-keeps-this-secret-value";
    const code = await createHandoff(db, { identity: google("g-h", "h@example.edu"), mode: "login", challenge: s256(verifier) });
    await expect(consumeHandoff(db, code, "w".repeat(50))).rejects.toMatchObject({ code: "invalid_state" });
    // A wrong guess burns the code too.
    await expect(consumeHandoff(db, code, verifier)).rejects.toMatchObject({ code: "invalid_state" });
    const code2 = await createHandoff(db, { identity: google("g-h", "h@example.edu"), mode: "login", challenge: s256(verifier) });
    expect((await consumeHandoff(db, code2, verifier)).identity.subject).toBe("g-h");
    await expect(consumeHandoff(db, code2, verifier)).rejects.toMatchObject({ code: "invalid_state" });
    const row = await db.select().from(s.oauthStates).where(eq(s.oauthStates.provider, "handoff"));
    expect(JSON.stringify(row)).not.toMatch(/token/i);
  });
});

describe("signing in with Google and Apple", () => {
  it("requires a matching signed Google hosted domain for school signup, but preserves known sign-ins", async () => {
    delete process.env.SIGNUP_AUDIENCE;
    const cfg = googleSignInConfig()!;
    const token = (hd?: string) => googleToken({ sub: "school-id", email: "Student@School.edu", nonce: "school", hd });
    for (const domain of [undefined, "other.edu"]) {
      const id = await verifyGoogleIdToken(cfg, await token(domain), "school");
      await expect(signInWithIdentity(db, id)).rejects.toMatchObject({ code: "school_verification_required" });
    }
    const id = await verifyGoogleIdToken(cfg, await token("School.edu"), "school");
    const code = await createHandoff(db, { identity: id, challenge: s256("verifier"), mode: "login" });
    const created = await signInWithIdentity(db, (await consumeHandoff(db, code, "verifier")).identity);
    expect(created.created).toBe(true);
    expect(await signInMethods(db, created.user)).toMatchObject({ schoolEmailVerified: true });
    process.env.SCHOOL_EMAIL_DOMAINS = "other.edu";
    expect((await signInWithIdentity(db, id)).user.id).toBe(created.user.id);
    await expect(signInWithIdentity(db, google("personal", "me@gmail.com"))).rejects.toMatchObject({ code: "school_email_required" });
    await expect(signInWithIdentity(db, apple("relay2", "anon@privaterelay.appleid.com", true))).rejects.toMatchObject({ code: "school_email_required" });
    await expect(signInWithIdentity(db, apple("school-apple", "a@other.edu"))).rejects.toMatchObject({ code: "school_verification_required" });
    await linkIdentity(db, created.user, apple("relay2", "anon@privaterelay.appleid.com", true));
    expect((await signInWithIdentity(db, apple("relay2", null))).user.id).toBe(created.user.id);
  });

  it("does not infer mailbox ownership from a third-party Google address", async () => {
    const id = { ...google("unmanaged", "outsider@example.org"), hostedDomain: undefined };
    await expect(signInWithIdentity(db, id)).rejects.toMatchObject({ code: "inbox_required" });
    const old = await createUser(db, id.email);
    await expect(linkIdentity(db, old, id)).rejects.toMatchObject({ code: "email_unverified" });
  });

  it("deduplicates personal Gmail dots and linked addresses without merging school addresses", async () => {
    const first = await signInWithIdentity(db, { ...google("mail-dot", "first.last@gmail.com"), hostedDomain: undefined });
    await expect(signInWithIdentity(db, google("mail-plain", "firstlast@gmail.com"))).rejects.toMatchObject({ code: "account_exists" });
    await linkIdentity(db, first.user, apple("second-mail", "second@example.edu"));
    await expect(signInWithIdentity(db, google("second-mail-google", "second@example.edu"))).rejects.toMatchObject({ code: "account_exists" });
    for (const local of ["a.b", "ab"]) {
      expect((await signInWithIdentity(db, google("distinct-" + local, local + "@example.edu"))).created).toBe(true);
    }
  });

  it("keeps a known subject on its own account when the provider returns another student's address", async () => {
    const first = await createUser(db, "primary@example.edu", { verified: true });
    const second = await createUser(db, "rotating-other@example.edu", { verified: true });
    await linkIdentity(db, first, google("rotating", "alias@example.edu"));
    const login = await signInWithIdentity(db, google("rotating", second.email));
    expect(login.user.id).toBe(first.id);
    expect((await reminderRecipients(db, first.id)).addresses).toEqual([first.email]);
    await expect(updateSettings(db, first, { notificationEmail: second.email })).rejects.toMatchObject({ code: "unverified_recipient" });
  });

  it("retires the old linked mailbox on reconnect without forwarding a student's saved preference", async () => {
    const user = await createUser(db, "reconnect@example.edu", { verified: true });
    const old = google("reconnect", "old@example.edu");
    await linkIdentity(db, user, old);
    await updateSettings(db, user, { notificationEmail: old.email });
    await linkIdentity(db, user, google(old.subject, "new@example.edu"));
    expect(await reminderRecipients(db, user.id)).toMatchObject({ addresses: [user.email, "new@example.edu"], recipient: null });
    await linkIdentity(db, user, { ...google(old.subject, "new@example.edu"), hostedDomain: undefined });
    expect((await reminderRecipients(db, user.id)).addresses).toEqual([user.email]);
  });

  it("creates a verified account on first sign-in and opens the same one afterwards", async () => {
    const first = await signInWithIdentity(db, google("g-new", "new@example.edu"), { timezone: "America/New_York" });
    expect(first.created).toBe(true);
    expect(first.user).toMatchObject({ email: "new@example.edu", passwordHash: null, timezone: "America/New_York" });
    expect(first.user.emailVerifiedAt).toBeInstanceOf(Date);
    const again = await signInWithIdentity(db, google("g-new", "new@example.edu"));
    expect(again).toMatchObject({ created: false, user: { id: first.user.id } });
    const [settings] = await db.select().from(s.userSettings).where(eq(s.userSettings.userId, first.user.id));
    expect(settings).toBeTruthy();
  });

  it("never attaches to an existing account because the email matches", async () => {
    const owner = await signup(db, { email: "owner@example.edu", password: "owner-password-123" });
    await expect(signInWithIdentity(db, google("g-attacker", "owner@example.edu"))).rejects.toMatchObject({ status: 409, code: "account_exists" });
    await expect(signInWithIdentity(db, apple("a-attacker", "OWNER@example.edu"))).rejects.toMatchObject({ code: "account_exists" });
    expect(await db.select().from(s.userIdentities).where(eq(s.userIdentities.userId, owner.id))).toHaveLength(0);
    expect((await login(db, "owner@example.edu", "owner-password-123")).id).toBe(owner.id);
  });

  it("refuses identities without a verified email, and keeps Apple's first-time email on later sign-ins", async () => {
    await expect(signInWithIdentity(db, google("g-unv", "unv@example.edu", false))).rejects.toMatchObject({ code: "email_unverified" });
    await expect(signInWithIdentity(db, apple("a-none", null))).rejects.toMatchObject({ code: "email_missing" });
    const first = await signInWithIdentity(db, { ...apple("a-relay", "xyz@privaterelay.appleid.com", true), name: "Ada Lovelace" }, { secret: { clientId: BUNDLE, refreshToken: "rt-1" } });
    expect(first.user).toMatchObject({ email: "xyz@privaterelay.appleid.com", name: "Ada Lovelace" });
    // Apple omits the email after the first authorization.
    const later = await signInWithIdentity(db, apple("a-relay", null));
    expect(later.user.id).toBe(first.user.id);
    const [identity] = await db.select().from(s.userIdentities).where(eq(s.userIdentities.subject, "a-relay"));
    expect(identity).toMatchObject({ email: "xyz@privaterelay.appleid.com", isPrivateEmail: true });
    expect(identity.secretEnc).not.toContain("rt-1");
  });
});

describe("linking and unlinking", () => {
  it("links a provider that vouches for the account email, which also verifies it", async () => {
    const u = await signup(db, { email: "linker@example.edu", password: "linker-password-1" });
    await linkIdentity(db, u, google("g-linker", "linker@example.edu"));
    const [after] = await db.select().from(s.users).where(eq(s.users.id, u.id));
    expect(after.emailVerifiedAt).toBeInstanceOf(Date);
    expect((await signInWithIdentity(db, google("g-linker", "linker@example.edu"))).user.id).toBe(u.id);
    const notice = emails.find((m) => m.to === "linker@example.edu" && /Google was added/.test(m.subject));
    expect(notice).toBeTruthy();
  });

  it("won't attach someone else's Google to an unverified account (pre-registration takeover)", async () => {
    // An attacker registered the victim's address and never verified it.
    const squatted = await signup(db, { email: "victim@example.edu", password: "attacker-password-1" });
    await expect(linkIdentity(db, squatted, google("g-attacker-2", "attacker@example.edu"))).rejects.toMatchObject({ status: 403, code: "email_unverified" });
    expect(await db.select().from(s.userIdentities).where(eq(s.userIdentities.userId, squatted.id))).toHaveLength(0);
    // Once the account's own address is verified, linking a differently-addressed provider is fine.
    const { token } = await sendVerificationEmail(db, squatted);
    await verifyEmail(db, token!);
    const [verified] = await db.select().from(s.users).where(eq(s.users.id, squatted.id));
    await linkIdentity(db, verified, google("g-other-address", "personal@example.com"));
  });

  it("refuses an identity already used by another account, and a second account from the same provider", async () => {
    const a = (await signInWithIdentity(db, google("g-a", "a-owner@example.edu"))).user;
    const b = (await signInWithIdentity(db, google("g-b", "b-owner@example.edu"))).user;
    await expect(linkIdentity(db, b, google("g-a", "a-owner@example.edu"))).rejects.toMatchObject({ code: "identity_in_use" });
    await expect(linkIdentity(db, a, google("g-a2", "a-owner@example.edu"))).rejects.toMatchObject({ code: "provider_linked" });
    const demo = await createUser(db, "demo-link@demo.local", { isDemo: true });
    await expect(linkIdentity(db, demo, google("g-demo", "demo-link@demo.local"))).rejects.toMatchObject({ code: "demo_restricted" });
  });

  it("keeps the last way in, revokes Apple on unlink, and only touches the student's own identities", async () => {
    const solo = (await signInWithIdentity(db, apple("a-solo", "solo@example.edu"), { secret: { clientId: BUNDLE, refreshToken: "rt-solo" } })).user;
    await expect(unlinkIdentity(db, solo, "apple")).rejects.toMatchObject({ code: "last_method" });
    await linkIdentity(db, solo, google("g-solo", "solo@example.edu"));
    const other = (await signInWithIdentity(db, apple("a-other", "other@example.edu"))).user;
    await unlinkIdentity(db, solo, "apple");
    expect(revoked).toContain("rt-solo");
    expect((await signInMethods(db, solo)).identities.map((i) => i.provider)).toEqual(["google"]);
    expect((await signInMethods(db, other)).identities.map((i) => i.provider)).toEqual(["apple"]);
    await expect(unlinkIdentity(db, solo, "apple")).rejects.toMatchObject({ status: 404 });
    // A password counts as a way in.
    const withPassword = await signup(db, { email: "pw-and-google@example.edu", password: "a-long-password-1" });
    await linkIdentity(db, withPassword, google("g-pw", "pw-and-google@example.edu"));
    await unlinkIdentity(db, withPassword, "google");
  });
});

describe("deletion, export and 1.0 accounts", () => {
  it("revokes Apple grants and removes identities when the account is deleted", async () => {
    const u = (await signInWithIdentity(db, apple("a-delete", "delete-me@example.edu"), { secret: { clientId: "app.duereminder.web", refreshToken: "rt-delete" } })).user;
    const exported = await exportData(db, u.id);
    expect(exported.signInMethods).toEqual([expect.objectContaining({ provider: "apple", email: "delete-me@example.edu" })]);
    expect(JSON.stringify(exported)).not.toContain("secretEnc");
    await deleteAccount(db, u.id);
    expect(revoked).toContain("rt-delete");
    expect(await db.select().from(s.userIdentities).where(eq(s.userIdentities.subject, "a-delete"))).toHaveLength(0);
    // The provider identity is free again: signing in creates a fresh account.
    expect((await signInWithIdentity(db, apple("a-delete", "delete-me@example.edu"))).created).toBe(true);
  });

  it("keeps a 1.0 account (password, unverified, no identities) working unchanged", async () => {
    const [legacy] = await db.insert(s.users).values({ email: "legacy@example.edu", passwordHash: await hashPassword("legacy-password-1"), timezone: "America/Los_Angeles" }).returning();
    await db.insert(s.userSettings).values({ userId: legacy.id });
    expect((await login(db, "legacy@example.edu", "legacy-password-1")).id).toBe(legacy.id);
    expect(await signInMethods(db, legacy)).toMatchObject({ emailVerified: false, password: true, identities: [] });
  });
});

describe("email verification and password reset (mock Resend)", () => {
  it("sends through Resend with the server key, verifies once, and refuses stale links", async () => {
    const u = await signup(db, { email: "verify@example.edu", password: "verify-password-1" });
    const { token } = await sendVerificationEmail(db, u);
    const mail = emails.find((m) => m.to === "verify@example.edu" && m.subject === "Verify your email")!;
    expect(mail.auth).toBe("Bearer re_test_key");
    expect(mail.text).toContain(`/verify?token=${token}`);
    await verifyEmail(db, token!);
    await expect(verifyEmail(db, token!)).rejects.toMatchObject({ code: "invalid_token" });
    const [after] = await db.select().from(s.users).where(eq(s.users.id, u.id));
    expect(after.emailVerifiedAt).toBeInstanceOf(Date);
    // Already verified: nothing more is sent.
    expect((await sendVerificationEmail(db, after)).sent).toBe(false);

    const late = await signup(db, { email: "late@example.edu", password: "late-password-12" });
    const { token: t1 } = await sendVerificationEmail(db, late, new Date(Date.now() - 25 * 3600 * 1000));
    await expect(verifyEmail(db, t1!)).rejects.toMatchObject({ code: "invalid_token" });
    // A new link replaces the old one.
    const { token: t2 } = await sendVerificationEmail(db, late);
    const { token: t3 } = await sendVerificationEmail(db, late);
    await expect(verifyEmail(db, t2!)).rejects.toMatchObject({ code: "invalid_token" });
    // A link only proves the address it was sent to.
    await db.update(s.users).set({ email: "changed@example.edu" }).where(eq(s.users.id, late.id));
    await expect(verifyEmail(db, t3!)).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("answers the same when delivery fails, and leaves no usable reset link behind", async () => {
    const u = await signup(db, { email: "bounce@example.edu", password: "bounce-password-1" });
    emailStatus = 500;
    expect(await requestPasswordReset(db, "bounce@example.edu")).toEqual({});
    expect(await db.select().from(s.passwordResets).where(eq(s.passwordResets.userId, u.id))).toHaveLength(0);
    expect(await requestPasswordReset(db, "nobody-here@example.edu")).toEqual({});
  });

  it("verifies the address on reset, notifies the student, and signs out every session", async () => {
    const u = await signup(db, { email: "reset-v11@example.edu", password: "reset-password-1" });
    const { token } = await requestPasswordReset(db, "reset-v11@example.edu");
    await resetPassword(db, token!, "brand-new-password-2");
    const [after] = await db.select().from(s.users).where(eq(s.users.id, u.id));
    expect(after.emailVerifiedAt).toBeInstanceOf(Date);
    expect(emails.some((m) => m.to === "reset-v11@example.edu" && m.subject === "Your password was changed")).toBe(true);
    await changePassword(db, after, "brand-new-password-2", "another-password-3");
    expect(emails.filter((m) => m.to === "reset-v11@example.edu" && m.subject === "Your password was changed")).toHaveLength(2);
    // A Google- or Apple-only account can set a password through the same link.
    const googleOnly = (await signInWithIdentity(db, google("g-setpw", "setpw@example.edu"))).user;
    const { token: t } = await requestPasswordReset(db, "setpw@example.edu");
    await resetPassword(db, t!, "first-password-123");
    expect((await login(db, "setpw@example.edu", "first-password-123")).id).toBe(googleOnly.id);
  });
});
