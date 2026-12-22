/**
 * Secret storage: AES-256-GCM with a key from ENCRYPTION_KEY (32 bytes, base64).
 * Used for OAuth tokens, Canvas API tokens and private ICS feed URLs.
 * Format: "v1.<iv b64url>.<tag b64url>.<ciphertext b64url>"
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

function key(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) throw new Error("ENCRYPTION_KEY is not configured (run `npm run keys`).");
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes, base64-encoded.");
  return buf;
}

export function signupCodeDigest(email: string, code: string): string {
  return createHmac("sha256", key()).update(`signup-code:${email}:${code}`).digest("hex");
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(enc: string): string {
  const [v, iv, tag, ct] = enc.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unsupported secret format");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

export function encryptJson(obj: unknown): string {
  return encryptSecret(JSON.stringify(obj));
}

export function decryptJson<T>(enc: string | null | undefined): T | null {
  if (!enc) return null;
  return JSON.parse(decryptSecret(enc)) as T;
}

/** A keyed, one-way fingerprint (HMAC-SHA256 under ENCRYPTION_KEY), so a guessed value can't be confirmed from a database copy. */
export function keyedHash(purpose: string, value: string): string {
  return createHmac("sha256", key()).update(`${purpose}:${value}`).digest("hex");
}

export function sha256(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
