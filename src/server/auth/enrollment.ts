import { sql, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client";
import { userIdentities, users } from "../db/schema";
import { ApiError } from "../errors";
import type { VerifiedIdentity } from "./providers";

// Unknown values keep the narrower policy. This gate applies only when creating an account.
export const schoolSignup = () => process.env.SIGNUP_AUDIENCE !== "verified";

export function schoolAddress(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return false;
  const configured = process.env.SCHOOL_EMAIL_DOMAINS?.trim();
  return configured
    ? configured.split(",").some(entry => entry.trim().toLowerCase() === domain)
    : domain.endsWith(".edu");
}

export function checkNewAddress(email: string) {
  if (!z.email().max(200).safeParse(email).success || email.endsWith("@demo.local")) {
    throw new ApiError(400, "Use a valid email address.", "invalid_email");
  }
  if (schoolSignup() && !schoolAddress(email)) {
    throw new ApiError(400, "Use your school email to create an account.", "school_email_required");
  }
  if (email.split("@")[0].includes("+")) {
    throw new ApiError(400, "Use your primary email without a + tag.", "primary_email_required");
  }
}

/** Google can verify a third-party address once without controlling its inbox today. */
export function vouchesForEmail(identity: VerifiedIdentity) {
  if (!identity.emailVerified || !identity.email) return false;
  if (identity.provider === "apple") return true;
  const domain = identity.email.trim().toLowerCase().split("@")[1];
  return !!domain && (domain === "gmail.com" || domain === identity.hostedDomain);
}

export function checkNewIdentity(identity: VerifiedIdentity, email: string) {
  checkNewAddress(email);
  if (schoolSignup() && (identity.provider !== "google" || !identity.hostedDomain || !vouchesForEmail(identity))) {
    throw new ApiError(403, "Sign up with your school email, then connect this account in Settings.", "school_verification_required");
  }
  if (!vouchesForEmail(identity)) {
    throw new ApiError(403, "Sign up by email, then connect this account in Settings.", "inbox_required");
  }
}

// Used for duplicate detection only. Never use a derived key to log in, recover, or deliver mail.
// Keep dots in all institutional domains. Include legacy accounts that registered with + tags.
function mailbox(value: SQLWrapper) {
  const domain = sql`split_part(lower(${value}), '@', 2)`;
  const local = sql`split_part(split_part(lower(${value}), '@', 1), '+', 1)`;
  return sql`case when ${domain} in ('gmail.com', 'googlemail.com')
    then replace(${local}, '.', '') || '@gmail.com'
    else ${local} || '@' || ${domain} end`;
}

/** Serialize email, Google and Apple creation for the same mailbox, including concurrent links. */
export async function reserveMailbox(tx: DB, email: string, ownerId?: string) {
  const key = mailbox(sql`${email}::text`);
  await tx.execute(sql`select pg_advisory_xact_lock(42871, hashtext(${key}))`);
  const [other] = await tx.select({ id: users.id }).from(users)
    .where(sql`${mailbox(users.email)} = ${key} ${ownerId ? sql`and ${users.id} <> ${ownerId}` : sql``}`).limit(1);
  const [linked] = await tx.select({ id: userIdentities.id }).from(userIdentities)
    .where(sql`${userIdentities.emailVerified} and ${mailbox(userIdentities.email)} = ${key}
      ${ownerId ? sql`and ${userIdentities.userId} <> ${ownerId}` : sql``}`).limit(1);
  if (other || linked) throw new ApiError(409, "An account with this email already exists. Sign in first.", "account_exists");
}
