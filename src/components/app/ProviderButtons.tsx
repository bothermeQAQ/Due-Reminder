"use client";
/**
 * "Continue with Google" and "Continue with Apple", drawn to each provider's branding guidelines
 * (Google: white or #131314 with the four-color G; Apple: black or white with the Apple logo).
 */
import { cn } from "@/components/ui";

export type Providers = { google: boolean; apple: boolean };

export function GoogleG({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden className={className}>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function AppleLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 814 1000" aria-hidden className={className} fill="currentColor">
      <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
    </svg>
  );
}

const base = "flex h-10 w-full items-center justify-center gap-2.5 rounded-control px-3 text-[14px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2";

/** Starts a browser sign-in; `mode=link` attaches the provider to the signed-in account. */
export function startProvider(provider: "google" | "apple", mode: "login" | "link" = "login") {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  window.location.assign(`/api/auth/${provider}/start?${new URLSearchParams({ mode, tz })}`);
}

export function ProviderButtons({ providers, className, showDivider = true }: { providers: Providers; className?: string; showDivider?: boolean }) {
  if (!providers.google && !providers.apple) return null;
  return (
    <div className={cn("space-y-2.5", className)}>
      {providers.apple && (
        <button type="button" onClick={() => startProvider("apple")} className={cn(base, "bg-black text-white hover:bg-black/85 dark:bg-white dark:text-black dark:hover:bg-white/90")}>
          <AppleLogo className="h-[17px] w-[17px] -translate-y-px" />
          Continue with Apple
        </button>
      )}
      {providers.google && (
        <button
          type="button"
          onClick={() => startProvider("google")}
          className={cn(base, "border border-[#747775] bg-white text-[#1F1F1F] hover:bg-[#F8F8F8] dark:border-[#8E918F] dark:bg-[#131314] dark:text-[#E3E3E3] dark:hover:bg-[#1E1F20]")}
          style={{ fontFamily: "Roboto, var(--font-sans), system-ui, sans-serif" }}
        >
          <GoogleG className="h-[18px] w-[18px]" />
          Continue with Google
        </button>
      )}
      {showDivider && <div className="flex items-center gap-3 pt-2 text-small text-ink-3" aria-hidden>
        <span className="h-px flex-1 bg-line" />
        or
        <span className="h-px flex-1 bg-line" />
      </div>}
    </div>
  );
}

/** Short messages for the codes a sign-in redirect can carry back. */
export function signInErrorMessage(code: string | null | undefined): string | null {
  switch (code) {
    case null:
    case undefined:
    case "":
    case "cancelled":
      return null;
    case "school_email_required":
      return "Use your school email to create an account.";
    case "school_verification_required":
      return "Sign up with your school email, then connect this account in Settings.";
    case "inbox_required":
      return "Sign up by email, then connect this account in Settings.";
    case "primary_email_required":
      return "Use your primary email without a + tag.";
    case "invalid_email":
      return "Use a valid email address.";
    case "account_exists":
      return "Sign in to the existing account, then connect this method in Settings.";
    case "identity_in_use":
      return "That account already signs in to a different Due Reminder account.";
    case "provider_linked":
      return "A different account from this provider is already connected. Remove it first.";
    case "email_unverified":
      return "Verify your email first.";
    case "unverified_email":
      return "That account's email address isn't verified.";
    case "email_missing":
      return "No email address was shared. Try again and share your email.";
    case "unavailable":
      return "This sign-in method isn't available.";
    case "rate_limited":
      return "Too many attempts. Try again in a few minutes.";
    case "demo_restricted":
      return "The sample workspace can't add sign-in methods.";
    default:
      return "Sign-in didn't complete. Try again.";
  }
}
