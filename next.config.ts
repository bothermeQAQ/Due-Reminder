import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";
// Only an https deployment may force https (a local `next start` on http://localhost must keep working).
const https = (process.env.APP_URL ?? "").startsWith("https://");

/**
 * Content-Security-Policy. Everything is served from our own origin (fonts are self-hosted, no CDNs,
 * no analytics). `'unsafe-inline'` for scripts remains because Next.js injects inline bootstrap scripts
 * and a nonce setup would force every page to render dynamically; `object-src`, framing and
 * cross-origin connections are closed. Development adds what React Fast Refresh needs.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  ...(https ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(https ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
];

const nextConfig: NextConfig = {
  // A second build (e.g. to verify while a local server is running from .next) can use its own folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Native / heavy server-only packages must not be bundled.
  serverExternalPackages: ["@napi-rs/canvas", "pg", "mailparser", "nodemailer", "web-push", "unpdf", "@electric-sql/pglite"],
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/api/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      // Class chat and review data must never sit in a browser or proxy cache.
      { source: "/api/chats/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      { source: "/api/admin/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
    ];
  },
};

export default nextConfig;
