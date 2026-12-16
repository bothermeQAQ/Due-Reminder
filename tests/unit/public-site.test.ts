import { afterEach, describe, expect, it, vi } from "vitest";
import { appSchema, pilotContact, publicMetadata, siteOrigin } from "@/server/public-site";
import { webSignup } from "@/server/auth/web-signup";

afterEach(() => vi.unstubAllEnvs());

describe("public entry points", () => {
  it("uses the configured public origin without credentials, paths or parameters", () => {
    vi.stubEnv("APP_URL", "https://planner.example.com/login?token=private");
    expect(publicMetadata("/").alternates?.canonical).toBe("https://planner.example.com/");
    for (const bad of ["http://localhost:3000", "invalid", "https://name:secret@planner.example.com"]) {
      vi.stubEnv("APP_URL", bad);
      expect(siteOrigin()).toBe("https://due-reminder.onrender.com");
    }
  });

  it("keeps session inquiries off by default and separate from the free app", () => {
    for (const invalid of ["", "student", "hello?bcc=other@example.com", "a@example.org\r\nbcc:evil@example.org"]) {
      vi.stubEnv("PILOT_CONTACT", invalid);
      expect(pilotContact()).toBeNull();
    }
    vi.stubEnv("PILOT_CONTACT", "help+session@example.org");
    expect(pilotContact()).toBe("help+session@example.org");
    expect(appSchema().offers.price).toBe("0");
  });

  it("offers signup only for methods available on the web for this audience", () => {
    for (const env of ["RESEND_API_KEY", "SMTP_HOST", "SMTP_URL"]) vi.stubEnv(env, "");
    vi.stubEnv("SIGNUP_AUDIENCE", "school");
    const providers = { google: false, apple: true, appleNative: true };
    expect(webSignup(providers).available).toBe(false);
    expect(webSignup({ ...providers, google: true }).available).toBe(true);
    vi.stubEnv("SIGNUP_AUDIENCE", "verified");
    expect(webSignup(providers).available).toBe(true);
    expect(webSignup({ ...providers, apple: false }).available).toBe(false);
    vi.stubEnv("SMTP_HOST", "localhost");
    vi.stubEnv("SMTP_FROM", "test@example.org");
    expect(webSignup({ ...providers, apple: false }).available).toBe(true);
  });
});
