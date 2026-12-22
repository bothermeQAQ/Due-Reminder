/** Identity of rooms and requests: course codes, offering keys, reference codes and ban fingerprints. */
import { randomInt } from "node:crypto";
import { normalizeCourseCode } from "../core/normalize";
import { keyedHash } from "../security/crypto";
import { SEASON_LABELS, type TermSeason } from "./constants";

/** "dsc190", "DSC-190" and "DSC 190" are one course; anything else is kept as typed, upper case. */
export function roomCourseCode(input: string): string {
  const trimmed = input.trim().replace(/\s+/g, " ");
  const normalized = normalizeCourseCode(trimmed);
  return normalized && normalized.replace(/\s+/g, "") === trimmed.toUpperCase().replace(/[\s_-]+/g, "") ? normalized : trimmed.toUpperCase();
}

/** Keep existing all-section room keys stable. A section has its own room and approvals. */
export function offeringKey(institutionId: string, termYear: number, termSeason: TermSeason, courseCode: string, section?: string | null): string {
  const key = `${institutionId}|${termYear}-${termSeason}|${roomCourseCode(courseCode)}`;
  return section ? `section:${section.toUpperCase()}|${key}` : key;
}

export function termLabel(season: TermSeason, year: number): string {
  return `${SEASON_LABELS[season]} ${year}`;
}

// No 0/O, 1/I/L or U, so a code read aloud or retyped can't be mistaken.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const block = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** A request's reference, e.g. "DR-7K4Q-9M2X": 30^8 ≈ 6.6e11 values. */
export function referenceCode(): string {
  return `DR-${block()}-${block()}`;
}

export function emailDomain(email: string): string {
  return email.trim().toLowerCase().split("@")[1] ?? "";
}

/** The mailbox an address delivers to: case, Gmail dots and + tags don't make a new person. */
export function mailboxKey(email: string): string {
  const [rawLocal = "", rawDomain = ""] = email.trim().toLowerCase().split("@");
  const domain = rawDomain === "googlemail.com" ? "gmail.com" : rawDomain;
  let local = rawLocal.split("+")[0];
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

/** Bans outlive the account: this keyed hash is all that is kept of the address. */
export function banFingerprint(email: string): string {
  return keyedHash("chat-ban", mailboxKey(email));
}

/** "Fall 2026" ordering: later terms first. */
export const SEASON_ORDER: Record<TermSeason, number> = { winter: 1, spring: 2, summer: 3, summer1: 3, summer2: 4, fall: 5 };
