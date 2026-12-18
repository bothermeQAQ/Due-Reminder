/**
 * Google and Apple sign-in, account side: which account a verified identity opens, linking and
 * unlinking, and the short-lived flow records that carry state, nonce and PKCE between redirects.
 *
 * Rules (docs/ACCOUNTS.md):
 * - An identity is found by (provider, subject), never by email. Matching emails never merge accounts:
 *   a new identity whose email already has an account is refused until the student signs in to that
 *   account and links the provider from Settings.
 * - Linking needs a signed-in session, and either a verified account email or a provider that vouches
 *   for that same email. That stops someone who registered an address they don't own from attaching
 *   their own Google or Apple account to it.
 * - The last way to sign in can't be removed.
 */
import { and, eq, lt } from "drizzle-orm";
import { IANAZone } from "luxon";
import type { DB } from "../db/client";
import { oauthStates, userIdentities, userSettings, users, type User } from "../db/schema";
import { ApiError } from "../errors";
import { decryptJson, encryptJson, randomToken, safeEqual, sha256 } from "../security/crypto";
import { appleConfig, appleRevoke, availableProviders, s256, type SignInProvider, type VerifiedIdentity } from "../auth/providers";
import { checkNewIdentity, reserveMailbox, schoolAddress, vouchesForEmail } from "../auth/enrollment";
import { notifySecurityEvent } from "./account-email";
import { emailConfigured } from "../notifications/channels";

const PROVIDER_NAMES: Record<SignInProvider, string> = { google: "Google", apple: "Apple" };
const FLOW_TTL = 10 * 60 * 1000;
const HANDOFF_TTL = 3 * 60 * 1000;

export type FlowMode = "login" | "link";
export type FlowClient = "web" | "ios";

export interface FlowData {
  nonce: string;
  mode: FlowMode;
  client: FlowClient;
  /** iOS only: S256 of the verifier the app keeps; the hand-off code is useless without it. */
  challenge?: string;
  timezone?: string;
}

/** A stored secret that lets the server revoke a provider grant later. */
export interface IdentitySecret {
  clientId: string;
  refreshToken: string;
}

// ───────────────────────────── Flow records ─────────────────────────────

export async function startFlow(db: DB, provider: SignInProvider, data: Omit<FlowData, "nonce">, opts: { userId?: string | null; codeVerifier?: string | null } = {}) {
  const state = randomToken(24);
  const nonce = randomToken(24);
  await db.insert(oauthStates).values({
    state,
    userId: opts.userId ?? null,
    provider: `signin-${provider}`,
    codeVerifier: opts.codeVerifier ?? null,
    data: { ...data, nonce },
    expiresAt: new Date(Date.now() + FLOW_TTL),
  });
  return { state, nonce };
}

/** Single use: the row is deleted as it is read. */
export async function consumeFlow(db: DB, provider: SignInProvider, state: string) {
  const [row] = await db.delete(oauthStates).where(eq(oauthStates.state, state)).returning();
  if (!row || row.provider !== `signin-${provider}` || row.expiresAt < new Date()) throw new ApiError(400, "This sign-in expired. Try again.", "invalid_state");
  return { userId: row.userId, codeVerifier: row.codeVerifier, data: row.data as unknown as FlowData };
}

/** Native Apple sign-in: a single-use nonce the app hashes into its request. */
export async function issueAppleNonce(db: DB, userId: string | null): Promise<string> {
  const nonce = randomToken(24);
  await db.insert(oauthStates).values({ state: sha256(`apple-native:${nonce}`), userId, provider: "signin-apple-native", expiresAt: new Date(Date.now() + FLOW_TTL) });
  return nonce;
}

export async function consumeAppleNonce(db: DB, nonce: string): Promise<{ userId: string | null }> {
  const [row] = await db.delete(oauthStates).where(eq(oauthStates.state, sha256(`apple-native:${nonce}`))).returning();
  if (!row || row.provider !== "signin-apple-native" || row.expiresAt < new Date()) throw new ApiError(400, "This sign-in expired. Try again.", "invalid_state");
  return { userId: row.userId };
}

interface HandoffData {
  identity: VerifiedIdentity;
  mode: FlowMode;
  challenge: string;
  timezone?: string;
}

/**
 * The iOS app finishes a browser sign-in by trading this code, with the verifier only it holds, for a
 * session (or a link on its current session). Only the identity is stored, never provider tokens.
 */
export async function createHandoff(db: DB, data: HandoffData): Promise<string> {
  const code = randomToken(32);
  await db.insert(oauthStates).values({ state: sha256(`handoff:${code}`), provider: "handoff", data: data as unknown as Record<string, unknown>, expiresAt: new Date(Date.now() + HANDOFF_TTL) });
  return code;
}

export async function consumeHandoff(db: DB, code: string, verifier: string): Promise<HandoffData> {
  const [row] = await db.delete(oauthStates).where(eq(oauthStates.state, sha256(`handoff:${code}`))).returning();
  const data = row?.data as unknown as HandoffData | undefined;
  if (!row || row.provider !== "handoff" || row.expiresAt < new Date() || !data || !safeEqual(s256(verifier), data.challenge)) {
    throw new ApiError(400, "This sign-in expired. Try again.", "invalid_state");
  }
  return data;
}

export async function purgeExpiredFlows(db: DB) {
  await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
}

// ───────────────────────────── Accounts ─────────────────────────────

const sameEmail = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** A unique-index violation, as Postgres reports it (Drizzle wraps it in `cause`). */
function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}

/** Sign-in and reconnect must retire the same outdated delivery address. Keep the
 * stable provider login even if another account already owns the new mailbox. */
async function refreshLinkedIdentity(db: DB, link: typeof userIdentities.$inferSelect, identity: VerifiedIdentity, secret?: IdentitySecret | null) {
  return db.transaction(async tx => {
    const [account] = await tx.select().from(users).where(eq(users.id, link.userId)).for("update");
    const disconnected = () => new ApiError(409, "This sign-in method was removed. Sign in again.", "identity_removed");
    if (!account) throw disconnected();
    const email = identity.email?.trim().toLowerCase();
    let verified = vouchesForEmail(identity);
    if (email && verified) {
      try {
        await reserveMailbox(tx, email, account.id);
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== "account_exists") throw e;
        verified = false;
      }
    }
    const now = new Date();
    const [saved] = await tx.update(userIdentities).set({
      lastUsedAt: now,
      // Apple may omit the email on later authorizations.
      ...(email ? { email, emailVerified: verified, isPrivateEmail: identity.isPrivateEmail } : {}),
      ...(secret ? { secretEnc: encryptJson(secret) } : {}),
    }).where(and(eq(userIdentities.id, link.id), eq(userIdentities.userId, account.id))).returning({ id: userIdentities.id });
    if (!saved) throw disconnected();
    if (!account.emailVerifiedAt && verified && sameEmail(email, account.email)) {
      const [updated] = await tx.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, account.id)).returning();
      return updated;
    }
    return account;
  });
}

/** Open the account this identity belongs to, or create one. Never attaches to an account by email. */
export async function signInWithIdentity(db: DB, identity: VerifiedIdentity, opts: { timezone?: string; secret?: IdentitySecret | null } = {}): Promise<{ user: User; created: boolean }> {
  const now = new Date();
  const [known] = await db
    .select()
    .from(userIdentities)
    .where(and(eq(userIdentities.provider, identity.provider), eq(userIdentities.subject, identity.subject)));
  if (known) {
    const user = await refreshLinkedIdentity(db, known, identity, opts.secret);
    return { user, created: false };
  }

  const email = identity.email?.trim().toLowerCase();
  if (!email) {
    throw new ApiError(400, `${PROVIDER_NAMES[identity.provider]} didn't share an email address. Try again, and choose to share your email.`, "email_missing");
  }
  if (!identity.emailVerified) throw new ApiError(400, `Your ${PROVIDER_NAMES[identity.provider]} email address isn't verified.`, "email_unverified");
  const accountExists = () =>
    new ApiError(
      409,
      "Sign in to the existing account, then connect this method in Settings.",
      "account_exists",
    );
  checkNewIdentity(identity, email);
  try {
    return await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as DB;
      await reserveMailbox(tx, email);
      const [user] = await tx
        .insert(users)
        .values({
          email,
          name: identity.name?.trim() || null,
          passwordHash: null,
          emailVerifiedAt: now,
          timezone: opts.timezone && IANAZone.isValidZone(opts.timezone) ? opts.timezone : "UTC",
        })
        .returning();
      await tx.insert(userSettings).values({ userId: user.id });
      await tx.insert(userIdentities).values({
        userId: user.id,
        provider: identity.provider,
        subject: identity.subject,
        email,
        emailVerified: vouchesForEmail(identity),
        isPrivateEmail: identity.isPrivateEmail,
        secretEnc: opts.secret ? encryptJson(opts.secret) : null,
        lastUsedAt: now,
      });
      return { user, created: true };
    });
  } catch (e) {
    // A concurrent sign-up took the email, or a concurrent sign-in created this identity.
    if (isUniqueViolation(e)) throw accountExists();
    throw e;
  }
}

export async function linkIdentity(db: DB, user: User, identity: VerifiedIdentity, opts: { secret?: IdentitySecret | null } = {}): Promise<void> {
  if (user.isDemo) throw new ApiError(403, "The sample workspace can't add sign-in methods.", "demo_restricted");
  const name = PROVIDER_NAMES[identity.provider];
  const [taken] = await db.select().from(userIdentities).where(and(eq(userIdentities.provider, identity.provider), eq(userIdentities.subject, identity.subject)));
  if (taken && taken.userId !== user.id) throw new ApiError(409, `This ${name} account already signs in to a different Due Reminder account.`, "identity_in_use");
  if (taken) {
    await refreshLinkedIdentity(db, taken, identity, opts.secret);
    return;
  }
  const [other] = await db.select({ id: userIdentities.id }).from(userIdentities).where(and(eq(userIdentities.userId, user.id), eq(userIdentities.provider, identity.provider)));
  if (other) throw new ApiError(409, `A different ${name} account is already connected. Remove it first.`, "provider_linked");
  const vouched = vouchesForEmail(identity) && sameEmail(identity.email, user.email);
  if (!user.emailVerifiedAt && !vouched) throw new ApiError(403, "Verify your email first.", "email_unverified");
  try {
    await db.transaction(async tx => {
      if (identity.email && vouchesForEmail(identity)) {
        await reserveMailbox(tx as unknown as DB, identity.email, user.id);
      }
      await tx.insert(userIdentities).values({
        userId: user.id,
        provider: identity.provider,
        subject: identity.subject,
        email: identity.email,
        emailVerified: vouchesForEmail(identity),
        isPrivateEmail: identity.isPrivateEmail,
        secretEnc: opts.secret ? encryptJson(opts.secret) : null,
        lastUsedAt: new Date(),
      });
      if (!user.emailVerifiedAt && vouched) await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError(409, `This ${name} account is already connected.`, "identity_in_use");
    throw e;
  }
  await notifySecurityEvent(user, { kind: "method_added", provider: identity.provider });
}

async function revokeIdentity(identity: { provider: string; secretEnc: string | null }) {
  if (identity.provider !== "apple" || !identity.secretEnc) return;
  const cfg = appleConfig();
  const secret = decryptJson<IdentitySecret>(identity.secretEnc);
  if (cfg && secret) await appleRevoke(cfg, secret.clientId, secret.refreshToken);
}

export async function unlinkIdentity(db: DB, user: User, provider: SignInProvider): Promise<void> {
  const identity = await db.transaction(async (tx) => {
    // Two devices may disconnect different providers at once. Count methods under the same user lock.
    const [account] = await tx.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, user.id)).for("update");
    const methods = await tx.select().from(userIdentities).where(eq(userIdentities.userId, user.id));
    const method = methods.find(m => m.provider === provider);
    if (!account || !method) throw new ApiError(404, `${PROVIDER_NAMES[provider]} isn't connected.`, "not_found");
    if (!account.passwordHash && methods.length === 1) {
      throw new ApiError(400, "Set a password or connect another sign-in method first.", "last_method");
    }
    await tx.delete(userIdentities).where(eq(userIdentities.id, method.id));
    return method;
  });
  await revokeIdentity(identity);
  await notifySecurityEvent(user, { kind: "method_removed", provider });
}

/** Before an account is deleted: revoke every provider grant the server can revoke. */
export async function revokeAllIdentities(db: DB, userId: string): Promise<void> {
  const rows = await db.select().from(userIdentities).where(eq(userIdentities.userId, userId));
  for (const r of rows) await revokeIdentity(r);
}

export async function signInMethods(db: DB, user: User) {
  const rows = await db.select().from(userIdentities).where(eq(userIdentities.userId, user.id));
  const providers = availableProviders();
  return {
    email: user.email,
    emailVerified: !!user.emailVerifiedAt,
    schoolEmailVerified: !!user.emailVerifiedAt && schoolAddress(user.email),
    password: !!user.passwordHash,
    identities: rows.map((r) => ({ provider: r.provider, email: r.email, isPrivateEmail: r.isPrivateEmail, createdAt: r.createdAt })),
    available: { google: providers.google, apple: providers.apple, appleNative: providers.appleNative, email: emailConfigured() },
  };
}
