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

export function clientIp(headers: Headers): string {
  return (headers.get("x-forwarded-for")?.split(",")[0] ?? headers.get("x-real-ip") ?? "local").trim().slice(0, 64);
}
