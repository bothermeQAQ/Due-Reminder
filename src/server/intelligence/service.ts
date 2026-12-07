/**
 * Semantic extraction as stored work: cache keys, runs as jobs (dedup, leases, retries), daily
 * budgets, change detection between runs, and retention. The extraction itself is
 * orchestrate.ts; this file decides when it runs and keeps what it found.
 *
 * Nothing here runs unless semanticStatus() says a provider is configured and enabled. With none
 * (the default, and production today), every entry point returns without calling anything.
 */
import { aiAllowed, aiAllowedForEmail } from "./consent";
import { createHash } from "node:crypto";
import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { extractionRuns, integrations, sourceObligations, sourceVersions, userSettings } from "../db/schema";
import type { WebDocument } from "../adapters/web";
import type { Candidate, TermInfo } from "../core/types";
import type { CourseContext, SourceDocument } from "./context";
import { materialize, type MaterializeContext } from "./materialize";
import { runSemanticExtraction, type RunOutcome } from "./orchestrate";
import { semanticConfig, semanticProvider, semanticStatus } from "./index";
import { shareableDocuments } from "./public-sources";
import { reserveRequest } from "./request-budget";
import { ProviderError, type SemanticConfig, type SemanticProvider } from "./provider";
import type { ValidatedExtraction } from "./validate";
import { CONTRACT_VERSION, INSTRUCTIONS_VERSION, PROCESSING_VERSION, RULES_VERSION } from "./versions";

export type ExtractionRun = typeof extractionRuns.$inferSelect;

/** A run that holds a lease longer than this is treated as abandoned and taken over. */
const RUN_LEASE_MS = 10 * 60_000;
/** Private results (a student's own files and emails) are kept only as long as an import may be reviewed. */
const PRIVATE_RETENTION_DAYS = 30;
/** Failed and skipped runs are kept this long for diagnosis. */
const FAILED_RETENTION_DAYS = 30;
/** Content versions kept per public source (the current one is always kept). */
const VERSIONS_KEPT = 5;

export interface RunContextKey {
  timezone: string;
  term: TermInfo | null;
  /** Course detected in the content itself (not a subscriber's label), so subscribers share runs. */
  courseCode?: string | null;
}

/** Everything that can change a result is in the key; a change to any of them is a new run. */
export function semanticCacheKey(p: { contentHash: string; context: RunContextKey; provider: string | null; model: string | null; scope: "public" | "private"; userId?: string | null }): string {
  const t = p.context.term;
  const material = {
    contentHash: p.contentHash,
    timezone: p.context.timezone,
    term: t ? { name: t.name, startDate: t.startDate, endDate: t.endDate, week1Start: t.week1Start ?? null, finalsStart: t.finalsStart ?? null, finalsEnd: t.finalsEnd ?? null, holidays: t.holidays ?? null } : null,
    courseCode: p.context.courseCode ?? null,
    extractor: "semantic",
    contract: CONTRACT_VERSION,
    instructions: INSTRUCTIONS_VERSION,
    processing: PROCESSING_VERSION,
    rules: RULES_VERSION,
    provider: p.provider,
    model: p.model,
    // A private run is never shared, even when two students upload the same file.
    owner: p.scope === "private" ? p.userId ?? null : null,
  };
  return createHash("sha256").update(JSON.stringify(material)).digest("hex");
}

export function toSourceDocuments(docs: Array<Pick<WebDocument, "viewUrl" | "path" | "title" | "blocks" | "lastModified">>): SourceDocument[] {
  return docs.map((d, i) => ({ id: `D${i + 1}`, url: d.viewUrl, path: d.path ?? null, title: d.title, blocks: d.blocks, lastModified: d.lastModified }));
}

/** Tokens and spend of semantic runs that finished since the start of today (UTC). Only reported usage counts. */
export async function usageToday(db: DB, now = new Date()): Promise<{ tokens: number; usd: number }> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [row] = await db
    .select({
      tokens: sql<number>`coalesce(sum(coalesce((${extractionRuns.usage}->>'inputTokens')::bigint, 0) + coalesce((${extractionRuns.usage}->>'outputTokens')::bigint, 0)), 0)::bigint`,
      usd: sql<number>`coalesce(sum(coalesce((${extractionRuns.usage}->>'costUsd')::numeric, 0)), 0)::float8`,
    })
    .from(extractionRuns)
    .where(and(eq(extractionRuns.extractor, "semantic"), gte(extractionRuns.finishedAt, start)));
  return { tokens: Number(row?.tokens ?? 0), usd: Number(row?.usd ?? 0) };
}

export interface EnqueueInput {
  scope: "public" | "private";
  userId?: string | null;
  sourceId?: string | null;
  sourceVersionId?: string | null;
  requestedByIntegrationId?: string;
  contentHash: string;
  context: RunContextKey;
}

/**
 * A failed or skipped run is never reused as a result. It is tried again once this long has passed
 * (a budget resets, an outage ends), and never sooner, so a failing source costs at most one try a day.
 */
const RETRY_FAILED_AFTER_MS = 24 * 3600_000;

/** The run for this key: the existing one, or a new pending one. Concurrent callers get the same row. */
export async function ensureRun(db: DB, input: EnqueueInput, config: SemanticConfig, now = new Date()): Promise<ExtractionRun> {
  const cacheKey = semanticCacheKey({ contentHash: input.contentHash, context: input.context, provider: config.provider, model: config.model, scope: input.scope, userId: input.userId });
  await db
    .insert(extractionRuns)
    .values({
      cacheKey,
      scope: input.scope,
      requestedByIntegrationId: input.requestedByIntegrationId,
      userId: input.scope === "private" ? input.userId ?? null : null,
      sourceId: input.sourceId ?? null,
      sourceVersionId: input.sourceVersionId ?? null,
      contentHash: input.contentHash,
      extractor: "semantic",
      contractVersion: CONTRACT_VERSION,
      instructionsVersion: INSTRUCTIONS_VERSION,
      processingVersion: PROCESSING_VERSION,
      rulesVersion: RULES_VERSION,
      provider: config.provider,
      model: config.model,
      context: { timezone: input.context.timezone, term: input.context.term, courseCode: input.context.courseCode ?? null },
      status: "pending",
      nextAttemptAt: now,
    })
    .onConflictDoNothing({ target: extractionRuns.cacheKey });
  const [run] = await db.select().from(extractionRuns).where(eq(extractionRuns.cacheKey, cacheKey));
  if (input.requestedByIntegrationId && run.requestedByIntegrationId !== input.requestedByIntegrationId && run.status !== "succeeded") {
    await db.update(extractionRuns).set({ requestedByIntegrationId: input.requestedByIntegrationId }).where(eq(extractionRuns.id, run.id));
  }
  if ((run.status === "failed" || run.status === "skipped") && run.finishedAt && now.getTime() - run.finishedAt.getTime() >= RETRY_FAILED_AFTER_MS) {
    const [again] = await db
      .update(extractionRuns)
      .set({ status: "pending", attempts: 0, nextAttemptAt: now, errorKind: null, error: null, finishedAt: null })
      .where(and(eq(extractionRuns.id, run.id), eq(extractionRuns.status, run.status), eq(extractionRuns.finishedAt, run.finishedAt)))
      .returning();
    if (again) return again;
    return (await db.select().from(extractionRuns).where(eq(extractionRuns.id, run.id)))[0];
  }
  return run;
}

/** Take a run to work on. Null when another worker holds it or it isn't due. */
export async function claimRun(db: DB, runId: string, now = new Date()): Promise<ExtractionRun | null> {
  const [run] = await db
    .update(extractionRuns)
    .set({ status: "running", leaseUntil: new Date(now.getTime() + RUN_LEASE_MS), attempts: sql`${extractionRuns.attempts} + 1`, startedAt: now })
    .where(
      and(
        eq(extractionRuns.id, runId),
        or(
          and(eq(extractionRuns.status, "pending"), or(isNull(extractionRuns.nextAttemptAt), lte(extractionRuns.nextAttemptAt, now))),
          and(eq(extractionRuns.status, "running"), lt(extractionRuns.leaseUntil, now)),
        ),
      ),
    )
    .returning();
  return run ?? null;
}

/** Runs that failed for a reason that may pass wait, then go back in the queue; after this many tries they stop. */
const MAX_RUN_ATTEMPTS = 4;
const retryDelayMs = (attempts: number) => Math.min(6 * 3600_000, 5 * 60_000 * 2 ** Math.max(0, attempts - 1));

/** Run a claimed job and store the outcome. Only a complete, validated result is stored as a success. */
async function executeRun(
  db: DB,
  run: ExtractionRun,
  documents: SourceDocument[],
  context: CourseContext,
  deps: { authorized: () => Promise<boolean>; provider: SemanticProvider; config: SemanticConfig; now?: Date; sleep?: (ms: number) => Promise<void> },
): Promise<RunOutcome> {
  const now = deps.now ?? new Date();
  const spent = await usageToday(db, now);
  const outcome = await runSemanticExtraction({
    runId: run.id,
    documents,
    context,
    provider: {
      ...deps.provider,
      async extract(req) {
        const settle = await reserveRequest(db, deps.config, req);
        if (!await deps.authorized()) {
          await settle({ inputTokens: 0, outputTokens: 0 });
          throw new ProviderError("cancelled", "Permission is no longer active.", false);
        }
        const response = await deps.provider.extract(req);
        if (response.usage) await settle(response.usage);
        return response;
      },
    },
    config: deps.config,
    remainingDailyTokens: Math.max(0, deps.config.dailyTokenBudget - spent.tokens),
    remainingDailyUsd: deps.config.dailyCostLimitUsd != null ? Math.max(0, deps.config.dailyCostLimitUsd - spent.usd) : null,
    sleep: deps.sleep,
  });
  const finishedAt = new Date();
  const usage = { ...outcome.usage, chunks: outcome.chunks };
  const timings = outcome.timings as unknown as Record<string, unknown>;
  // The run must still hold its lease: a run that outlived it was taken over, and its result is dropped.
  const held = and(eq(extractionRuns.id, run.id), eq(extractionRuns.status, "running"), eq(extractionRuns.leaseUntil, run.leaseUntil!));
  if (outcome.status === "succeeded" && outcome.extraction) {
    const result = { obligations: outcome.extraction.obligations, meetings: outcome.extraction.meetings, policies: outcome.extraction.policies, issues: outcome.extraction.issues, dropped: outcome.extraction.dropped, received: outcome.extraction.received };
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as DB;
      const [mine] = await tx.update(extractionRuns).set({ status: "succeeded", result: result as unknown as Record<string, unknown>, usage, timings, model: outcome.model ?? run.model, errorKind: null, error: null, leaseUntil: null, finishedAt }).where(held).returning({ id: extractionRuns.id });
      if (!mine) return;
      const rows = obligationRows(run.id, materializeForRecord(outcome.extraction!, run, documents));
      if (rows.length) await tx.insert(sourceObligations).values(rows).onConflictDoNothing();
    });
    return outcome;
  }
  const retry = outcome.retryable && (run.attempts ?? 1) < MAX_RUN_ATTEMPTS;
  await db
    .update(extractionRuns)
    .set({
      status: retry ? "pending" : outcome.status === "skipped" ? "skipped" : "failed",
      nextAttemptAt: retry ? new Date(finishedAt.getTime() + retryDelayMs(run.attempts)) : null,
      errorKind: outcome.errorKind,
      error: outcome.error?.slice(0, 500) ?? null,
      usage,
      timings,
      leaseUntil: null,
      finishedAt,
    })
    .where(held);
  return outcome;
}

/** Candidate-level rows for change detection; external ids use a neutral prefix, not a subscriber's. */
function materializeForRecord(extraction: ValidatedExtraction, run: ExtractionRun, documents: SourceDocument[]): Candidate[] {
  const ctx = run.context as { timezone: string; term: TermInfo | null };
  return materialize(extraction.obligations, { timezone: ctx.timezone, term: ctx.term, sourceType: "web", externalIdPrefix: "src", documents });
}

export function obligationSignature(c: Pick<Candidate, "title" | "dueAt" | "startAt" | "endAt" | "dateStatus" | "requirement" | "lateDueAt" | "type">): string {
  return createHash("sha256")
    .update(JSON.stringify([c.title, c.type, c.dueAt ?? null, c.startAt ?? null, c.endAt ?? null, c.lateDueAt ?? null, c.dateStatus, c.requirement ?? "required"]))
    .digest("hex")
    .slice(0, 32);
}

export function obligationRows(runId: string, candidates: Candidate[]): Array<typeof sourceObligations.$inferInsert> {
  const seen = new Set<string>();
  const out: Array<typeof sourceObligations.$inferInsert> = [];
  for (const c of candidates) {
    if (seen.has(c.externalId)) continue;
    seen.add(c.externalId);
    out.push({
      runId,
      key: c.externalId,
      title: c.title,
      type: c.type,
      requirement: c.requirement ?? "required",
      dueAt: c.dueAt ? new Date(c.dueAt) : null,
      startAt: c.startAt ? new Date(c.startAt) : null,
      endAt: c.endAt ? new Date(c.endAt) : null,
      dateStatus: c.dateStatus,
      seriesKey: c.seriesKey ?? null,
      rule: null,
      signature: obligationSignature(c),
      candidate: c as unknown as Record<string, unknown>,
    });
  }
  return out;
}

export interface ObligationDiff {
  added: string[];
  removed: string[];
  changed: string[];
  unchanged: number;
}

/** What changed between two runs of one source, by stable key. */
export function diffObligations(prev: Array<{ key: string; signature: string }>, next: Array<{ key: string; signature: string }>): ObligationDiff {
  const before = new Map(prev.map((r) => [r.key, r.signature]));
  const after = new Map(next.map((r) => [r.key, r.signature]));
  const diff: ObligationDiff = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const [k, sig] of after) {
    const old = before.get(k);
    if (old == null) diff.added.push(k);
    else if (old !== sig) diff.changed.push(k);
    else diff.unchanged++;
  }
  for (const k of before.keys()) if (!after.has(k)) diff.removed.push(k);
  return diff;
}

/** The latest succeeded run of a public source before this one, and how the source changed since. */
export async function changesSincePrevious(db: DB, run: ExtractionRun): Promise<ObligationDiff | null> {
  if (!run.sourceId) return null;
  const [prev] = await db
    .select({ id: extractionRuns.id })
    .from(extractionRuns)
    .where(and(eq(extractionRuns.sourceId, run.sourceId), eq(extractionRuns.status, "succeeded"), ne(extractionRuns.id, run.id), lt(extractionRuns.createdAt, run.createdAt)))
    .orderBy(sql`${extractionRuns.createdAt} desc`)
    .limit(1);
  if (!prev) return null;
  const rows = async (id: string) => db.select({ key: sourceObligations.key, signature: sourceObligations.signature }).from(sourceObligations).where(eq(sourceObligations.runId, id));
  return diffObligations(await rows(prev.id), await rows(run.id));
}

/**
 * Background: work through pending public runs. Each run reads its stored source version, so a
 * queued run never refetches. When one succeeds, every subscriber of the source syncs soon after.
 */
export async function processSemanticQueue(db: DB, now = new Date(), opts: { limit?: number; config?: SemanticConfig; sleep?: (ms: number) => Promise<void> } = {}): Promise<number> {
  const config = opts.config ?? semanticConfig();
  if (!semanticStatus(config).available) return 0;
  const provider = semanticProvider(config);
  if (!provider) return 0;
  const due = await db
    .select({ id: extractionRuns.id })
    .from(extractionRuns)
    .where(
      and(
        eq(extractionRuns.extractor, "semantic"),
        eq(extractionRuns.scope, "public"),
        or(and(eq(extractionRuns.status, "pending"), or(isNull(extractionRuns.nextAttemptAt), lte(extractionRuns.nextAttemptAt, now))), and(eq(extractionRuns.status, "running"), lt(extractionRuns.leaseUntil, now))),
      ),
    )
    .orderBy(asc(extractionRuns.createdAt))
    .limit(opts.limit ?? 2);
  let done = 0;
  for (const d of due) {
    const run = await claimRun(db, d.id, now);
    if (!run) continue;
    const [version] = run.sourceVersionId ? await db.select().from(sourceVersions).where(eq(sourceVersions.id, run.sourceVersionId)) : [];
    if (!version || !shareableDocuments(version.documents as WebDocument[])) {
      await db.update(extractionRuns).set({ status: "failed", errorKind: "other", error: "The public source version is unavailable.", leaseUntil: null, finishedAt: new Date() }).where(eq(extractionRuns.id, run.id));
      continue;
    }
    const ctx = run.context as { timezone: string; term: TermInfo | null; courseCode?: string | null };
    const documents = toSourceDocuments(version.documents as WebDocument[]);
    const authorized = async () => {
      if (!run.requestedByIntegrationId || !run.sourceId || run.processingVersion !== PROCESSING_VERSION || run.model !== config.model || run.provider !== config.provider) return false;
      const [subscriber] = await db.select({ allowAiProcessing: userSettings.allowAiProcessing, aiNotice: userSettings.aiNotice, aiDecisionAt: userSettings.aiDecisionAt }).from(integrations)
        .innerJoin(userSettings, eq(integrations.userId, userSettings.userId))
        .where(and(eq(integrations.id, run.requestedByIntegrationId), eq(integrations.publicSourceId, run.sourceId)));
      return aiAllowed(subscriber);
    };
    const outcome = await executeRun(db, run, documents, { timezone: ctx.timezone, term: ctx.term, courseCode: ctx.courseCode ?? undefined, reference: now.toISOString().slice(0, 10) }, { authorized, provider, config, now, sleep: opts.sleep });
    done++;
    if (outcome.status === "succeeded") {
      // What changed since the previous reading of this source, kept with the run for diagnosis.
      const changes = await changesSincePrevious(db, run);
      if (changes) {
        const [fresh] = await db.select({ result: extractionRuns.result }).from(extractionRuns).where(eq(extractionRuns.id, run.id));
        const summary = { added: changes.added.slice(0, 50), removed: changes.removed.slice(0, 50), changed: changes.changed.slice(0, 50), unchanged: changes.unchanged };
        await db.update(extractionRuns).set({ result: { ...(fresh?.result ?? {}), changes: summary } }).where(eq(extractionRuns.id, run.id));
      }
    }
    if (outcome.status === "succeeded" && run.sourceId) {
      // Subscribers pick the result up on their next sync; bring it forward for those that sync automatically.
      await db
        .update(integrations)
        .set({ nextSyncAt: now })
        .where(and(eq(integrations.publicSourceId, run.sourceId), eq(integrations.autoSync, true), or(isNull(integrations.nextSyncAt), sql`${integrations.nextSyncAt} > ${now}`)));
    }
  }
  return done;
}

/**
 * A student's own file or pasted text, read now (they are waiting on the import). The run is
 * recorded under their account for usage, budgets and deduplication, and deleted with it.
 */
export async function runPrivateSemantic(db: DB, userId: string, documents: SourceDocument[], context: CourseContext, contentHash: string, opts: { email?: boolean; config?: SemanticConfig; now?: Date } = {}): Promise<ValidatedExtraction | null> {
  const config = opts.config ?? semanticConfig();
  if (!semanticStatus(config).available) return null;
  const provider = semanticProvider(config);
  if (!provider) return null;
  const now = opts.now ?? new Date();
  const authorized = async () => {
    const [s] = await db.select({ allowAiProcessing: userSettings.allowAiProcessing, allowAiForGmail: userSettings.allowAiForGmail, aiNotice: userSettings.aiNotice, aiDecisionAt: userSettings.aiDecisionAt })
      .from(userSettings).where(eq(userSettings.userId, userId));
    return opts.email ? aiAllowedForEmail(s) : aiAllowed(s);
  };
  if (!await authorized()) return null;
  const run = await ensureRun(db, { scope: "private", userId, contentHash, context: { timezone: context.timezone, term: context.term ?? null, courseCode: context.courseCode ?? null } }, config, now);
  if (run.status === "succeeded" && run.result) return run.result as unknown as ValidatedExtraction;
  const claimed = await claimRun(db, run.id, now);
  if (!claimed) return null;
  const outcome = await executeRun(db, claimed, documents, context, { authorized, provider, config, now });
  return outcome.status === "succeeded" ? outcome.extraction : null;
}

/** The stored result of a public run for this subscriber's view of the source, if it is ready. */
export function materializeRun(run: ExtractionRun, documents: SourceDocument[], ctx: Omit<MaterializeContext, "documents" | "timezone" | "term">): Candidate[] {
  if (run.status !== "succeeded" || !run.result) return [];
  const c = run.context as { timezone: string; term: TermInfo | null };
  return materialize((run.result as unknown as ValidatedExtraction).obligations, { ...ctx, timezone: c.timezone, term: c.term, documents });
}

/** Retention: private results, old failures and superseded source versions are removed. */
export async function cleanupIntelligence(db: DB, now = new Date()): Promise<{ runs: number; versions: number }> {
  const privateCutoff = new Date(now.getTime() - PRIVATE_RETENTION_DAYS * 86_400_000);
  const failedCutoff = new Date(now.getTime() - FAILED_RETENTION_DAYS * 86_400_000);
  const runs = await db
    .delete(extractionRuns)
    .where(or(and(eq(extractionRuns.scope, "private"), lt(extractionRuns.createdAt, privateCutoff)), and(inArray(extractionRuns.status, ["failed", "skipped"]), lt(extractionRuns.createdAt, failedCutoff))))
    .returning({ id: extractionRuns.id });
  // Keep the newest few versions of each source; older ones (and their runs) go.
  const old = await db.execute(sql`
    select id from (
      select v.id, row_number() over (partition by v.source_id order by v.fetched_at desc) as n,
             exists (select 1 from public_sources s where s.current_version_id = v.id) as current
      from source_versions v
    ) ranked where n > ${VERSIONS_KEPT} and not current`);
  const ids = ((old as unknown as { rows?: Array<{ id: string }> }).rows ?? []).map((r) => r.id);
  if (ids.length) await db.delete(sourceVersions).where(inArray(sourceVersions.id, ids));
  return { runs: runs.length, versions: ids.length };
}
