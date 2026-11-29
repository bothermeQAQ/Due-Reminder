/** Fixed-window rate limiter backed by Postgres (works across instances). */
import { sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { rateLimits } from "../db/schema";
import { ApiError } from "../errors";

export async function rateLimit(db: DB, key: string, limit: number, windowSeconds: number) {
  const now = new Date();
  const windowStart = new Date(now.getTime() - windowSeconds * 1000);
  const [row] = await db
    .insert(rateLimits)
    .values({ key, count: 1, windowStart: now })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`CASE WHEN ${rateLimits.windowStart} < ${windowStart} THEN 1 ELSE ${rateLimits.count} + 1 END`,
        windowStart: sql`CASE WHEN ${rateLimits.windowStart} < ${windowStart} THEN ${now} ELSE ${rateLimits.windowStart} END`,
      },
    })
    .returning({ count: rateLimits.count });
  if (row.count > limit) throw new ApiError(429, "Too many requests — please wait a moment and try again.", "rate_limited");
}

/**
 * The client address for rate limiting. Each proxy *appends* the address it saw to X-Forwarded-For,
 * so behind N trusted proxies (TRUSTED_PROXY_HOPS, default 1) the client is the N-th entry from the
 * right. The left-most entries are whatever the client sent and can be forged — using them let anyone
 * dodge the login, demo and password-reset limits with a fake header.
 * Deployments must sit behind a proxy that sets X-Forwarded-For (see docs/SETUP.md, deployment).
 */
export function clientIp(headers: Headers): string {
  const hops = Math.max(1, Math.floor(Number(process.env.TRUSTED_PROXY_HOPS ?? 1)) || 1);
  const chain = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const ip = chain.length ? chain[Math.max(0, chain.length - hops)] : headers.get("x-real-ip") ?? "local";
  return ip.trim().slice(0, 64);
}
