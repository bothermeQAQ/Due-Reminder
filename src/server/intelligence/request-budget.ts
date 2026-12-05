import { eq, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { rateLimits } from "../db/schema";
import { ProviderError, type SemanticConfig, type SemanticRequest, type TokenUsage } from "./provider";

/** Reserve before transmission, including retries. Unknown usage keeps the reservation. The daily
 * counters contain no student identifiers and survive account deletion, restarts and multiple workers. */
export async function reserveRequest(db: DB, config: SemanticConfig, req: SemanticRequest) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  // A conservative byte bound, including the response schema and message framing.
  const input = Buffer.byteLength(req.input + req.instructions + JSON.stringify(req.schema)) + 1024;
  const maximum = { inputTokens: input, outputTokens: req.maxOutputTokens };
  const counters = [
    { key: `ai-tokens:${day}`, limit: config.dailyTokenBudget, units: (u: TokenUsage) => u.inputTokens + u.outputTokens },
  ];
  if (config.dailyCostLimitUsd != null) {
    const { priceInputPerMTok, priceOutputPerMTok } = config;
    if (!priceInputPerMTok || !priceOutputPerMTok) throw new ProviderError("budget", "AI pricing is missing.", false);
    counters.push({
      key: `ai-microusd:${day}`, limit: Math.floor(config.dailyCostLimitUsd * 1e6),
      units: (u) => Math.ceil(u.inputTokens * priceInputPerMTok + u.outputTokens * priceOutputPerMTok),
    });
  }
  await db.transaction(async (tx) => {
    for (const c of counters) {
      const count = c.units(maximum);
      const limit = Math.min(c.limit, 2147483647);
      if (count > limit) throw new ProviderError("budget", "The daily AI budget is reached.", false);
      const rows = await tx.insert(rateLimits).values({ key: c.key, windowStart: now, count })
        .onConflictDoUpdate({ target: rateLimits.key, set: { count: sql`${rateLimits.count} + ${count}` },
          setWhere: sql`${rateLimits.count} <= ${limit - count}` }).returning({ key: rateLimits.key });
      if (!rows.length) throw new ProviderError("budget", "The daily AI budget is reached.", false);
    }
  });
  return async (usage: TokenUsage) => {
    for (const c of counters) {
      await db.update(rateLimits).set({ count: sql`${rateLimits.count} + ${c.units(usage) - c.units(maximum)}` }).where(eq(rateLimits.key, c.key));
    }
  };
}
