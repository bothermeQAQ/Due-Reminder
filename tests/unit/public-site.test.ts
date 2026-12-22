import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { appSchema, publicMetadata, siteOrigin } from "@/server/public-site";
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

  it("lists the app as free and offers no paid session on the landing page or the guide", () => {
    vi.stubEnv("PILOT_CONTACT", "help+session@example.org");
    expect(appSchema().offers.price).toBe("0");
    for (const page of ["src/app/page.tsx", "src/app/guides/canvas-and-syllabus/page.tsx", "src/server/public-site.ts"]) {
      const source = readFileSync(page, "utf8");
      expect(source).not.toMatch(/PILOT_CONTACT|pilotContact|US\$\s?\d|id="session"|#session/);
    }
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
