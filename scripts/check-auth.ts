/** Configuration inventory only. No network requests, account changes or credentials in output. */
import { loadEnv } from "./env";
import { availableProviders } from "../src/server/auth/providers";
import { schoolSignup } from "../src/server/auth/enrollment";
import { emailConfigured } from "../src/server/notifications/channels";

loadEnv();
const env = process.env;
const { google, apple, appleNative } = availableProviders();
const production = process.argv.includes("--production");
let failed = false;
function check(label: string, ok: boolean, hint: string) {
  console.log(ok ? "✓" : "–", label, ok ? "configured" : hint);
  if (!ok) failed = true;
}
function hostname(url: string | undefined) {
  try { return new URL(url || "").hostname; } catch { return ""; }
}
const local = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);
const resend = !!env.RESEND_API_KEY && !!(env.EMAIL_FROM || env.SMTP_FROM);
const testMail = resend
  ? /@resend\.dev\b/i.test(env.EMAIL_FROM || env.SMTP_FROM || "") || !!env.RESEND_API_URL
  : local(env.SMTP_URL ? hostname(env.SMTP_URL) : env.SMTP_HOST || "");
console.log("Settings only. Live delivery and provider authorization still need testing.");
console.log("Signup audience", schoolSignup() ? (env.SCHOOL_EMAIL_DOMAINS?.trim() ? "school (exact list)" : "school (.edu)") : "verified email");
check("Signup audience", !env.SIGNUP_AUDIENCE || ["verified", "school"].includes(env.SIGNUP_AUDIENCE), "unknown value, using school");
if (schoolSignup() && env.SCHOOL_EMAIL_DOMAINS?.trim()) {
  check("School domains", env.SCHOOL_EMAIL_DOMAINS.split(",").every(d => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(d.trim())), "use comma-separated domains");
}
const host = hostname(env.APP_URL);
check("Application URL", !!host && (!production || (env.APP_URL?.startsWith("https://") === true && !local(host))), "check APP_URL");
check("Code signing key", Buffer.from(env.ENCRYPTION_KEY ?? "", "base64").length === 32, "check ENCRYPTION_KEY without rotating it");
check("Email signup", emailConfigured() && !testMail, testMail ? "test mail only" : "set RESEND_API_KEY and EMAIL_FROM, or SMTP");
check("Google web", google, "check GOOGLE_SIGNIN_CLIENT_ID and GOOGLE_SIGNIN_CLIENT_SECRET");
check("Apple web", apple, "check APPLE_SERVICES_ID and Apple key settings");
check("Apple iOS", appleNative, "check APPLE_BUNDLE_ID and Apple key settings");
check("Google iOS", google && appleNative, "requires both Google and Apple iOS settings");
if (production && failed) process.exitCode = 1;
