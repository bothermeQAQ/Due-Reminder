import { describe, expect, it } from "vitest";
import { assertSafeUrl, isPublicAddress, UnsafeUrlError } from "../../src/server/security/safe-fetch";

describe("SSRF protection", () => {
  it.each(["127.0.0.1", "10.0.0.5", "172.16.3.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "224.0.0.1"])("blocks %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
  it.each(["8.8.8.8", "140.82.112.3", "2606:4700:4700::1111"])("allows public %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it.each([
    "http://localhost/admin",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data/",
    "file:///etc/passwd",
    "gopher://example.com/",
    "https://user:pass@example.com/",
    "https://example.com:8443/",
    "http://metadata.google.internal/",
    "http://printer.local/",
  ])("rejects %s", async (u) => {
    await expect(assertSafeUrl(u)).rejects.toBeInstanceOf(UnsafeUrlError);
  });
  it("converts webcal:// to https", async () => {
    const r = await assertSafeUrl("webcal://8.8.8.8/feed.ics");
    expect(r.url.protocol).toBe("https:");
  });
});

import { clientIp } from "../../src/server/security/rate-limit";

describe("client address for rate limits", () => {
  const h = (xff?: string, real?: string) => new Headers({ ...(xff ? { "x-forwarded-for": xff } : {}), ...(real ? { "x-real-ip": real } : {}) });
  it("uses the address appended by the trusted proxy, not one the client forged", () => {
    expect(clientIp(h("1.2.3.4, 203.0.113.9"))).toBe("203.0.113.9");
    expect(clientIp(h("203.0.113.9"))).toBe("203.0.113.9");
  });
  it("honours TRUSTED_PROXY_HOPS for chains of proxies", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    try {
      expect(clientIp(h("forged, 203.0.113.9, 10.0.0.2"))).toBe("203.0.113.9");
    } finally {
      delete process.env.TRUSTED_PROXY_HOPS;
    }
  });
  it("falls back to X-Real-IP, then a single local bucket", () => {
    expect(clientIp(h(undefined, "198.51.100.7"))).toBe("198.51.100.7");
    expect(clientIp(h())).toBe("local");
  });
});
