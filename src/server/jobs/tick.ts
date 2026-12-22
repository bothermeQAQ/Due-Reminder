/**
 * The background tick: due syncs → reminders/overdue/digests → deliveries → queued semantic
 * extraction (only when configured) → cleanup (including class chat retention).
 * Idempotent and safe to run concurrently: a DB lease prevents overlapping ticks, integration
 * leases prevent double syncs, and notification dedupe keys prevent duplicate reminders.
 * Triggered by `npm run worker`, `POST /api/cron/tick`, or the opt-in in-process scheduler.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { rateLimits } from "../db/schema";
import { purgeExpiredSessions } from "../auth/session";
import { deliverPending, generateDigests, generateReminders } from "../notifications/scheduler";
import { runDueSyncs } from "../services/integrations";
import { purgeExpiredDemos } from "../services/accounts";
import { cleanupIntelligence, processSemanticQueue } from "../intelligence/service";
import { chatMaintenance } from "../community/cleanup";

// Each acquisition increments count, even after expiry. It identifies the current owner.
async function claimLease(db: DB, name: string, ttlSeconds: number) {
  const now = new Date();
  const stale = new Date(now.getTime() - ttlSeconds * 1000);
  const rows = await db
    .insert(rateLimits)
    .values({ key: `lease:${name}`, count: 1, windowStart: now })
    .onConflictDoUpdate({ target: rateLimits.key, set: { windowStart: now, count: sql`${rateLimits.count} + 1` }, setWhere: sql`${rateLimits.windowStart} < ${stale}` })
    .returning({ generation: rateLimits.count });
  return rows[0]?.generation;
}

export async function acquireLease(db: DB, name: string, ttlSeconds: number): Promise<boolean> {
  return (await claimLease(db, name, ttlSeconds)) !== undefined;
}

function leaseOwner(name: string, generation?: number) {
  return and(eq(rateLimits.key, `lease:${name}`), generation === undefined ? undefined : eq(rateLimits.count, generation));
}

export async function releaseLease(db: DB, name: string, generation?: number) {
  await db.update(rateLimits).set({ windowStart: new Date(0) }).where(leaseOwner(name, generation));
}

export interface TickResult {
  ran: boolean;
  syncs?: number;
  reminders?: number;
  overdue?: number;
  digests?: number;
  deliveries?: { sent: number; failed: number; skipped: number };
  semanticRuns?: number;
  purgedDemos?: number;
  chat?: Awaited<ReturnType<typeof chatMaintenance>>;
  ms?: number;
  errors?: string[];
}

// Passing a time fixes it for a replay. Live steps read their own time after any slow sync.
export async function tick(db: DB, now?: Date, opts: { skipSyncs?: boolean } = {}): Promise<TickResult> {
  const t0 = Date.now();
  const ttl = 300;
  const generation = await claimLease(db, "tick", ttl);
  if (generation === undefined) return { ran: false };
  let renewedAt = t0;
  let superseded = false;
  const res: TickResult = { ran: true, errors: [] };
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (superseded) return;
    try {
      // A single slow step may outlive the lease. Leave the remaining work to its new owner.
      if (Date.now() - renewedAt >= ttl * 1000) {
        const renewed = await db.update(rateLimits).set({ windowStart: new Date() })
          .where(leaseOwner("tick", generation)).returning({ key: rateLimits.key });
        if (!renewed.length) {
          superseded = true;
          return;
        }
        renewedAt = Date.now();
      }
      return await fn();
    } catch (e) {
      res.errors!.push(`${name} failed`);
      console.error(`[tick] ${name} failed`, e instanceof Error ? e.name : "UnknownError");
      return undefined;
    }
  };
  try {
    if (!opts.skipSyncs) res.syncs = await step("syncs", () => runDueSyncs(db, now));
    const r = await step("reminders", () => generateReminders(db, now));
    res.reminders = r?.reminders;
    res.overdue = r?.overdue;
    res.digests = await step("digests", () => generateDigests(db, now));
    res.deliveries = await step("deliveries", () => deliverPending(db, now));
    // Last, so a slow provider never delays reminders. Does nothing unless a provider is configured.
    res.semanticRuns = await step("semantic", () => processSemanticQueue(db, now));
    res.purgedDemos = await step("cleanup", async () => {
      // The longest request limit and AI budget windows are one day. Keep scheduler leases.
      await db.delete(rateLimits).where(sql`${rateLimits.key} not like 'lease:%' and ${rateLimits.windowStart} < now() - interval '2 days'`);
      await purgeExpiredSessions(db);
      await cleanupIntelligence(db, now);
      return purgeExpiredDemos(db);
    });
    res.chat = await step("chat", () => chatMaintenance(db, now));
  } finally {
    await releaseLease(db, "tick", generation);
  }
  res.ms = Date.now() - t0;
  return res;
}
