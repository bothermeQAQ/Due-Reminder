/**
 * Integrations: connection lifecycle, real status reporting, and the sync runner.
 * Secrets (feed URLs, tokens) are encrypted at rest and never leave the server; DTOs only carry a
 * masked target.
 */
import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { integrations, oauthStates, processedMessages, syncRuns, taskSources, tasks, users, type Integration, type User } from "../db/schema";
import { ApiError } from "../errors";
import { decryptJson, encryptJson, maskUrl, randomToken } from "../security/crypto";
import { UnsafeUrlError } from "../security/safe-fetch";
import { fetchIcsFeed, FeedAuthError, normalizeFeedUrl, parseIcs } from "../adapters/canvas-ics";
import { CanvasAuthError, CanvasClient, canvasAuthorizeUrl, canvasExchangeCode, canvasOAuthConfigs, canvasRefresh, normalizeCanvasBaseUrl, syncCanvasApi, type CanvasOAuthTokens } from "../adapters/canvas-api";
import {
  buildGmailQuery,
  DEFAULT_GMAIL_FILTERS,
  exchangeGmailCode,
  gmailAuthorizeUrl,
  GmailAuthError,
  GmailClient,
  gmailWebLink,
  googleOAuthConfig,
  pkcePair,
  refreshGmailToken,
  revokeGoogleToken,
  type GmailFilters,
  type GmailTokens,
} from "../adapters/gmail";
import { extractFromEmail, parseRawEmail } from "../adapters/email";
import { extractFromDocuments, fetchSource } from "../adapters/web";
import { markMissingAsRemoved } from "../engine/ingest";
import { queueNotification } from "../notifications/queue";
import type { AdapterResult, Candidate } from "../core/types";
import { routeCandidates } from "./imports";
import { userContext } from "./context";
import type { IntegrationDTO } from "@/lib/types";

export type IntegrationKind = "canvas_ics" | "canvas_api" | "gmail" | "web";

/** How long one sync may hold its lease. A sync still "syncing" after this was interrupted. */
export const SYNC_LEASE_MS = 10 * 60 * 1000;
const INTERRUPTED = "The last sync was interrupted because the server stopped. It will run again shortly.";

/** A "syncing" row whose lease has run out belongs to a sync that died (restart, crash, sleep). */
export function isInterrupted(i: Pick<Integration, "status" | "lockedUntil">, now = new Date()): boolean {
  return i.status === "syncing" && (!i.lockedUntil || i.lockedUntil < now);
}

export function toIntegrationDTO(i: Integration, lastRun?: typeof syncRuns.$inferSelect | null): IntegrationDTO {
  const { feedUrlMasked, ...safeConfig } = i.config as Record<string, unknown> & { feedUrlMasked?: string };
  const interrupted = isInterrupted(i);
  return {
    id: i.id,
    kind: i.kind,
    label: i.label,
    // Never show "Syncing now…" for a sync that is no longer running.
    status: (interrupted ? (i.lastSyncStatus === "error" ? "error" : "connected") : i.status) as IntegrationDTO["status"],
    target: (feedUrlMasked as string) ?? (i.config.baseUrl as string) ?? (i.config.email as string) ?? (i.config.url as string) ?? null,
    config: safeConfig,
    autoSync: i.autoSync,
    lastSyncedAt: i.lastSyncedAt?.toISOString() ?? null,
    lastSyncStatus: i.lastSyncStatus,
    lastError: interrupted ? INTERRUPTED : i.lastError,
    nextSyncAt: i.nextSyncAt?.toISOString() ?? null,
    lastRun: lastRun
      ? { status: lastRun.status, stats: lastRun.stats, startedAt: lastRun.startedAt.toISOString(), finishedAt: lastRun.finishedAt?.toISOString() ?? null, error: lastRun.error }
      : null,
  };
}

export async function listIntegrations(db: DB, userId: string): Promise<IntegrationDTO[]> {
  const rows = await db.select().from(integrations).where(eq(integrations.userId, userId)).orderBy(integrations.createdAt);
  if (!rows.length) return [];
  const runs = await db.select().from(syncRuns).where(and(eq(syncRuns.userId, userId), inArray(syncRuns.integrationId, rows.map((r) => r.id)))).orderBy(desc(syncRuns.startedAt));
  return rows.map((r) => toIntegrationDTO(r, runs.find((x) => x.integrationId === r.id) ?? null));
}

async function owned(db: DB, userId: string, id: string): Promise<Integration> {
  const [i] = await db.select().from(integrations).where(and(eq(integrations.id, id), eq(integrations.userId, userId)));
  if (!i) throw new ApiError(404, "Integration not found.");
  return i;
}

// ───────────────────────── Connect flows ─────────────────────────

export async function connectCanvasIcs(db: DB, user: User, rawUrl: string, label?: string): Promise<IntegrationDTO> {
  let url: string;
  try {
    url = normalizeFeedUrl(rawUrl);
  } catch {
    throw new ApiError(400, "That doesn't look like a URL. Copy the Calendar Feed link from Canvas → Calendar → Calendar Feed.");
  }
  if (!/\.ics(\?|$)/i.test(new URL(url).pathname + new URL(url).search) && !/\/feeds\/calendars\//.test(url)) {
    throw new ApiError(400, "Expected a calendar feed URL ending in .ics (Canvas → Calendar → Calendar Feed).");
  }
  // Validate by fetching once before saving.
  try {
    const body = await fetchIcsFeed(url);
    parseIcs(body, { timezone: user.timezone });
  } catch (e) {
    if (e instanceof UnsafeUrlError) throw new ApiError(400, e.message);
    throw new ApiError(400, `Couldn't read that feed: ${(e as Error).message}`);
  }
  const host = new URL(url).host;
  const [row] = await db
    .insert(integrations)
    .values({
      userId: user.id,
      kind: "canvas_ics",
      label: label?.slice(0, 100) || (/canvas|instructure/i.test(host) ? `Canvas calendar (${host})` : `Calendar feed (${host})`),
      status: "connected",
      config: { host, feedUrlMasked: maskUrl(url) },
      secretEnc: encryptJson({ url }),
      nextSyncAt: new Date(),
    })
    .returning();
  await runSync(db, row.id, user.id, "connect").catch(() => {});
  return (await listIntegrations(db, user.id)).find((i) => i.id === row.id)!;
}

export async function connectCanvasToken(db: DB, user: User, baseUrlRaw: string, token: string): Promise<IntegrationDTO> {
  const baseUrl = normalizeCanvasBaseUrl(baseUrlRaw);
  const client = new CanvasClient({ baseUrl, getAccessToken: async () => token });
  let profile: { name?: string };
  try {
    profile = await client.get<{ name?: string }>("/api/v1/users/self");
  } catch (e) {
    if (e instanceof CanvasAuthError) throw new ApiError(400, "Canvas rejected this token. Check it was copied fully and hasn't expired.");
    if (e instanceof UnsafeUrlError) throw new ApiError(400, e.message);
    throw new ApiError(400, `Couldn't reach Canvas at ${baseUrl}: ${(e as Error).message}`);
  }
  const [row] = await db
    .insert(integrations)
    .values({ userId: user.id, kind: "canvas_api", label: `Canvas API (${new URL(baseUrl).host})`, status: "connected", config: { baseUrl, mode: "token", accountName: profile.name ?? null }, secretEnc: encryptJson({ mode: "token", accessToken: token }), nextSyncAt: new Date() })
    .returning();
  await runSync(db, row.id, user.id, "connect").catch(() => {});
  return (await listIntegrations(db, user.id)).find((i) => i.id === row.id)!;
}

async function createState(db: DB, userId: string, provider: string, verifier: string | null) {
  const state = randomToken(24);
  await db.insert(oauthStates).values({ state, userId, provider, codeVerifier: verifier, expiresAt: new Date(Date.now() + 10 * 60 * 1000) });
  return state;
}

async function consumeState(db: DB, userId: string, state: string, providerPrefix: string) {
  const [row] = await db.delete(oauthStates).where(eq(oauthStates.state, state)).returning();
  if (!row || row.userId !== userId || !row.provider.startsWith(providerPrefix) || row.expiresAt < new Date()) throw new ApiError(400, "Authorization session expired or invalid. Please try connecting again.");
  return row;
}

export async function startGmailOAuth(db: DB, user: User): Promise<string> {
  const cfg = googleOAuthConfig();
  if (!cfg) throw new ApiError(400, "Gmail isn't configured on this server yet (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET). See docs/SETUP.md.", "configuration_required");
  const { verifier, challenge } = pkcePair();
  const state = await createState(db, user.id, "gmail", verifier);
  return gmailAuthorizeUrl(cfg, state, challenge, user.email.includes("@") ? undefined : undefined);
}

export async function finishGmailOAuth(db: DB, user: User, code: string, state: string): Promise<string> {
  const cfg = googleOAuthConfig();
  if (!cfg) throw new ApiError(400, "Gmail isn't configured.");
  const st = await consumeState(db, user.id, state, "gmail");
  const tokens = await exchangeGmailCode(cfg, code, st.codeVerifier!);
  const client = new GmailClient(async () => tokens.accessToken, async () => null);
  const profile = await client.getProfile();
  const ctx = await userContext(db, user);
  const existing = (await db.select().from(integrations).where(and(eq(integrations.userId, user.id), eq(integrations.kind, "gmail"))))[0];
  const prevFilters = (existing?.config.filters as GmailFilters | undefined) ?? null;
  const filters: GmailFilters = prevFilters ?? { ...DEFAULT_GMAIL_FILTERS };
  void ctx;
  const values = {
    status: "connected",
    label: `Gmail (${profile.emailAddress})`,
    config: { email: profile.emailAddress, filters, scope: tokens.scope ?? null },
    secretEnc: encryptJson(tokens),
    lastError: null,
    nextSyncAt: new Date(),
    consecutiveFailures: 0,
    updatedAt: new Date(),
  };
  let id: string;
  if (existing) {
    // Keep the previous refresh token if Google didn't send a new one.
    const prev = decryptJson<GmailTokens>(existing.secretEnc);
    if (!tokens.refreshToken && prev?.refreshToken) values.secretEnc = encryptJson({ ...tokens, refreshToken: prev.refreshToken });
    await db.update(integrations).set(values).where(eq(integrations.id, existing.id));
    id = existing.id;
  } else {
    id = (await db.insert(integrations).values({ userId: user.id, kind: "gmail", ...values }).returning())[0].id;
  }
  return id;
}

export async function startCanvasOAuth(db: DB, user: User, baseUrlRaw: string): Promise<string> {
  const baseUrl = normalizeCanvasBaseUrl(baseUrlRaw);
  const cfg = canvasOAuthConfigs().find((c) => c.baseUrl === baseUrl);
  if (!cfg) throw new ApiError(400, `No Canvas developer key is configured for ${baseUrl}. OAuth requires a key issued by your school's Canvas admins; use the Calendar Feed instead.`, "awaiting_approval");
  const state = await createState(db, user.id, `canvas:${baseUrl}`, null);
  return canvasAuthorizeUrl(cfg, `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/api/integrations/canvas/oauth/callback`, state);
}

export async function finishCanvasOAuth(db: DB, user: User, code: string, state: string): Promise<string> {
  const st = await consumeState(db, user.id, state, "canvas:");
  const baseUrl = st.provider.slice("canvas:".length);
  const cfg = canvasOAuthConfigs().find((c) => c.baseUrl === baseUrl);
  if (!cfg) throw new ApiError(400, "Canvas OAuth is no longer configured for this instance.");
  const tokens = await canvasExchangeCode(cfg, code, `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/api/integrations/canvas/oauth/callback`);
  const [row] = await db
    .insert(integrations)
    .values({ userId: user.id, kind: "canvas_api", label: `Canvas (${new URL(baseUrl).host})`, status: "connected", config: { baseUrl, mode: "oauth" }, secretEnc: encryptJson(tokens), nextSyncAt: new Date() })
    .returning();
  return row.id;
}

export async function addWebSource(db: DB, user: User, url: string, course?: { code?: string | null; name?: string | null }): Promise<{ integration: IntegrationDTO; batchId: string | null }> {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new ApiError(400, "Enter a full URL starting with https://");
  }
  const count = (await db.select({ id: integrations.id }).from(integrations).where(and(eq(integrations.userId, user.id), eq(integrations.kind, "web")))).length;
  if (count >= 20) throw new ApiError(400, "You can monitor up to 20 websites.");
  const [row] = await db
    .insert(integrations)
    .values({ userId: user.id, kind: "web", label: u.host === "github.com" ? `GitHub: ${u.pathname.slice(1)}` : `${u.host}${u.pathname}`.slice(0, 100), status: "connected", config: { url: u.toString(), course: course ?? null, reviewed: false }, autoSync: !user.isDemo, nextSyncAt: null })
    .returning();
  const r = await runSync(db, row.id, user.id, "connect");
  return { integration: (await listIntegrations(db, user.id)).find((i) => i.id === row.id)!, batchId: r.batchId ?? null };
}

export async function updateIntegration(db: DB, userId: string, id: string, patch: { label?: string; autoSync?: boolean; gmailFilters?: GmailFilters; includeAllEvents?: boolean; course?: { code?: string | null; name?: string | null } }) {
  const i = await owned(db, userId, id);
  const config = { ...i.config };
  if (patch.gmailFilters && i.kind === "gmail") config.filters = patch.gmailFilters;
  if (patch.includeAllEvents !== undefined && i.kind === "canvas_ics") config.includeAllEvents = patch.includeAllEvents;
  if (patch.course !== undefined && i.kind === "web") config.course = patch.course;
  await db
    .update(integrations)
    .set({ label: patch.label ?? i.label, autoSync: patch.autoSync ?? i.autoSync, config, updatedAt: new Date() })
    .where(eq(integrations.id, id));
}

/** Disconnect: revokes OAuth grants where possible, deletes secrets; optionally deletes derived data. */
export async function disconnectIntegration(db: DB, userId: string, id: string, deleteData: boolean): Promise<{ revoked: boolean; deletedTasks: number }> {
  const i = await owned(db, userId, id);
  let revoked = false;
  if (i.kind === "gmail" && i.secretEnc) {
    const t = decryptJson<GmailTokens>(i.secretEnc);
    if (t) revoked = await revokeGoogleToken(t.refreshToken ?? t.accessToken);
  }
  let deletedTasks = 0;
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    if (deleteData) {
      const srcs = await tx.select({ id: taskSources.id, taskId: taskSources.taskId }).from(taskSources).where(and(eq(taskSources.userId, userId), eq(taskSources.integrationId, id)));
      if (srcs.length) {
        await tx.delete(taskSources).where(inArray(taskSources.id, srcs.map((s) => s.id)));
        const taskIds = [...new Set(srcs.map((s) => s.taskId))];
        const remaining = await tx.select({ taskId: taskSources.taskId }).from(taskSources).where(inArray(taskSources.taskId, taskIds));
        const keep = new Set(remaining.map((r) => r.taskId));
        const orphan = taskIds.filter((t) => !keep.has(t));
        if (orphan.length) {
          await tx.delete(tasks).where(and(eq(tasks.userId, userId), inArray(tasks.id, orphan)));
          deletedTasks = orphan.length;
        }
      }
    } else {
      await tx.update(taskSources).set({ integrationId: null }).where(and(eq(taskSources.userId, userId), eq(taskSources.integrationId, id)));
    }
    await tx.delete(processedMessages).where(eq(processedMessages.integrationId, id));
    await tx.delete(integrations).where(eq(integrations.id, id));
  });
  return { revoked, deletedTasks };
}

// ───────────────────────── Sync runner ─────────────────────────

class ConfigError extends Error {}

function classify(e: unknown): { status: string; message: string; auth: boolean } {
  if (e instanceof FeedAuthError || e instanceof CanvasAuthError || e instanceof GmailAuthError) return { status: "authorization_required", message: e.message, auth: true };
  if (e instanceof UnsafeUrlError || e instanceof ConfigError) return { status: "configuration_required", message: e.message, auth: false };
  return { status: "error", message: (e as Error).message?.slice(0, 500) || "Sync failed", auth: false };
}

export interface SyncResult {
  status: "ok" | "error" | "busy";
  stats: Record<string, number>;
  batchId?: string | null;
  error?: string;
  warnings?: string[];
}

export async function runSync(db: DB, integrationId: string, userId: string, trigger: "manual" | "auto" | "connect"): Promise<SyncResult> {
  const now = new Date();
  // Lease: only one sync per integration at a time (safe with multiple workers).
  const [leased] = await db
    .update(integrations)
    .set({ lockedUntil: new Date(now.getTime() + SYNC_LEASE_MS), status: "syncing" })
    .where(and(eq(integrations.id, integrationId), eq(integrations.userId, userId), or(isNull(integrations.lockedUntil), lt(integrations.lockedUntil, now))))
    .returning();
  if (!leased) return { status: "busy", stats: {}, error: "A sync is already running." };
  const [run] = await db.insert(syncRuns).values({ userId, integrationId, trigger, status: "running" }).returning();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  const ctx = await userContext(db, user);
  try {
    const out = await syncByKind(db, user, leased, ctx, trigger);
    const interval = Math.max(15, ctx.settings.syncIntervalMinutes || 60);
    await db
      .update(integrations)
      .set({
        status: "connected",
        lastSyncedAt: new Date(),
        lastSyncStatus: "ok",
        lastError: out.warnings.length ? out.warnings.slice(0, 3).join(" ") : null,
        consecutiveFailures: 0,
        nextSyncAt: ctx.settings.syncIntervalMinutes > 0 ? new Date(Date.now() + interval * 60 * 1000) : null,
        lockedUntil: null,
        cursor: out.cursor ?? leased.cursor,
        secretEnc: out.secretEnc ?? leased.secretEnc,
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, integrationId));
    await db.update(syncRuns).set({ status: "ok", stats: out.stats, finishedAt: new Date() }).where(eq(syncRuns.id, run.id));
    return { status: "ok", stats: out.stats, batchId: out.batchId, warnings: out.warnings };
  } catch (e) {
    const c = classify(e);
    const failures = leased.consecutiveFailures + 1;
    const backoffMin = Math.min(24 * 60, 15 * 2 ** Math.min(failures, 6));
    await db
      .update(integrations)
      .set({ status: c.status, lastSyncStatus: "error", lastError: c.message, consecutiveFailures: failures, lockedUntil: null, nextSyncAt: c.auth ? null : new Date(Date.now() + backoffMin * 60 * 1000), updatedAt: new Date() })
      .where(eq(integrations.id, integrationId));
    await db.update(syncRuns).set({ status: "error", error: c.message, finishedAt: new Date() }).where(eq(syncRuns.id, run.id));
    if (c.auth || failures === 3) {
      await queueNotification(db, userId, {
        kind: "sync_error",
        title: c.auth ? `Reconnect ${leased.label}` : `Sync problem: ${leased.label}`,
        body: c.auth ? `${c.message} Your existing tasks are kept; reconnect to resume updates.` : `${c.message} We'll keep retrying automatically.`,
        url: "/integrations",
        dedupeKey: `sync_error:${integrationId}:${c.status}:${DateTime.now().toISODate()}`,
      });
    }
    return { status: "error", stats: {}, error: c.message };
  }
}

interface KindOutput {
  stats: Record<string, number>;
  warnings: string[];
  batchId?: string | null;
  cursor?: Record<string, unknown>;
  secretEnc?: string;
}

async function applyResult(db: DB, user: User, integ: Integration, r: AdapterResult, label: string, opts: { bulk: boolean; forceReview?: boolean }): Promise<KindOutput> {
  const sourceType = r.candidates[0]?.sourceType ?? (integ.kind === "web" ? "web" : integ.kind === "gmail" ? "gmail" : (integ.kind as "canvas_ics"));
  const routed = await routeCandidates(db, user.id, r.candidates, { integrationId: integ.id, sourceType, label, bulk: opts.bulk, forceReview: opts.forceReview });
  let removed = 0;
  if (r.snapshotIds && !opts.forceReview) {
    removed = await markMissingAsRemoved(db, user.id, { integrationId: integ.id, sourceType, seenExternalIds: r.snapshotIds, window: r.snapshotWindow, notify: true });
  }
  return {
    stats: { found: r.candidates.length, applied: routed.applied, created: routed.created, updated: routed.updated, conflicts: routed.conflicts, toReview: routed.review, removed },
    warnings: r.warnings,
    batchId: routed.batchId,
  };
}

async function syncByKind(db: DB, user: User, integ: Integration, ctx: Awaited<ReturnType<typeof userContext>>, trigger: string): Promise<KindOutput> {
  const firstSync = !integ.lastSyncedAt;
  if (integ.kind === "canvas_ics") {
    const secret = decryptJson<{ url: string }>(integ.secretEnc);
    if (!secret?.url) throw new ConfigError("Feed URL missing — reconnect the calendar feed.");
    const body = await fetchIcsFeed(secret.url);
    const r = parseIcs(body, { timezone: ctx.tz, courseTimezone: ctx.term?.timezone, includeAllEvents: !!integ.config.includeAllEvents });
    return applyResult(db, user, integ, r, integ.label, { bulk: firstSync });
  }
  if (integ.kind === "canvas_api") {
    const baseUrl = integ.config.baseUrl as string;
    let secret = decryptJson<{ mode: "token"; accessToken: string } | CanvasOAuthTokens>(integ.secretEnc);
    if (!secret) throw new ConfigError("Canvas credentials missing — reconnect.");
    let newSecret: string | undefined;
    const refresh = async (): Promise<string | null> => {
      if (secret!.mode !== "oauth" || !("refreshToken" in secret!) || !secret!.refreshToken) return null;
      const cfg = canvasOAuthConfigs().find((c) => c.baseUrl === baseUrl);
      if (!cfg) return null;
      const t = await canvasRefresh(cfg, secret!.refreshToken);
      secret = t;
      newSecret = encryptJson(t);
      return t.accessToken;
    };
    const client = new CanvasClient({
      baseUrl,
      getAccessToken: async () => {
        if (secret!.mode === "oauth" && "expiresAt" in secret! && secret!.expiresAt && secret!.expiresAt < Date.now() + 60_000) await refresh();
        return secret!.accessToken;
      },
      onUnauthorized: refresh,
    });
    const r = await syncCanvasApi(client, baseUrl, { timezone: ctx.tz, term: ctx.term });
    const out = await applyResult(db, user, integ, r, integ.label, { bulk: firstSync });
    return { ...out, secretEnc: newSecret };
  }
  if (integ.kind === "gmail") return syncGmail(db, user, integ, ctx, firstSync);
  if (integ.kind === "web") {
    const url = integ.config.url as string;
    const course = (integ.config.course as { code?: string; name?: string } | null) ?? null;
    const src = await fetchSource(url);
    const hashes = Object.fromEntries(src.docs.map((d) => [d.viewUrl, d.contentHash]));
    const prev = (integ.cursor.hashes as Record<string, string> | undefined) ?? {};
    const changedDocs = src.docs.filter((d) => prev[d.viewUrl] !== d.contentHash).length;
    const r = extractFromDocuments(src.docs, { timezone: ctx.tz, term: ctx.term, course, sourceType: src.kind === "github" ? "github" : "web" }, { repoName: src.repoName });
    r.warnings.push(...src.warnings);
    // An empty extraction may be a temporary maintenance or sign-in page, not a deleted schedule.
    if (!r.candidates.length) {
      r.warnings.unshift(firstSync
        ? "No deadlines found. Check that the course schedule is visible without signing in."
        : "No deadlines found during this sync. Previously imported tasks were kept. Check whether the course schedule is still visible without signing in.");
    }
    if (!r.candidates.length || src.warnings.length) delete r.snapshotIds;
    const out = await applyResult(db, user, integ, r, `${integ.label}${trigger === "connect" ? "" : " (update)"}`, { bulk: false, forceReview: !integ.config.reviewed });
    return { ...out, stats: { ...out.stats, pages: src.docs.length, changedPages: changedDocs }, cursor: { ...integ.cursor, hashes, detected: r.detected } };
  }
  throw new ConfigError(`Unknown integration kind ${integ.kind}`);
}

async function syncGmail(db: DB, user: User, integ: Integration, ctx: Awaited<ReturnType<typeof userContext>>, firstSync: boolean): Promise<KindOutput> {
  const cfg = googleOAuthConfig();
  if (!cfg) throw new ConfigError("Gmail OAuth is not configured on this server.");
  let tokens = decryptJson<GmailTokens>(integ.secretEnc);
  if (!tokens) throw new GmailAuthError("Gmail authorization missing — reconnect Gmail.");
  let newSecret: string | undefined;
  const refresh = async () => {
    if (!tokens?.refreshToken) throw new GmailAuthError("No refresh token — reconnect Gmail.");
    tokens = await refreshGmailToken(cfg, tokens.refreshToken);
    newSecret = encryptJson(tokens);
    return tokens.accessToken;
  };
  const client = new GmailClient(async () => {
    if (tokens!.expiresAt < Date.now() + 60_000) await refresh();
    return tokens!.accessToken;
  }, refresh);
  const filters = { ...DEFAULT_GMAIL_FILTERS, ...((integ.config.filters as GmailFilters) ?? {}) };
  const lastEpoch = (integ.cursor.lastSyncEpoch as number | undefined) ?? null;
  const after = lastEpoch ? lastEpoch - 3600 : Date.now() / 1000 - filters.lookbackDays * 86400;
  const q = buildGmailQuery(filters, after);
  const startedEpoch = Math.floor(Date.now() / 1000);
  const ids = await client.listMessageIds(q, 100);
  const seen = ids.length
    ? new Set((await db.select({ id: processedMessages.messageId }).from(processedMessages).where(and(eq(processedMessages.integrationId, integ.id), inArray(processedMessages.messageId, ids.map((i) => i.id))))).map((r) => r.id))
    : new Set<string>();
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  let processed = 0;
  // Oldest first so later messages (e.g. an extension after a reminder) are applied last.
  for (const m of [...ids].reverse()) {
    if (seen.has(m.id)) continue;
    const raw = await client.getRaw(m.id);
    const parsed = await parseRawEmail(Buffer.from(raw.raw, "base64url"));
    const ex = extractFromEmail(parsed, {
      sourceType: "gmail",
      messageKey: `gmail:${m.id}`,
      timezone: ctx.tz,
      term: ctx.term,
      monitoredCourses: filters.courses.length ? filters.courses : undefined,
      sourceUrl: gmailWebLink(parsed.messageId, m.id),
    });
    candidates.push(...ex.candidates.map((c) => ({ ...c, sourceUrl: gmailWebLink(parsed.messageId, m.id), evidenceLocation: { ...(c.evidenceLocation ?? {}), gmailId: m.id } })));
    warnings.push(...ex.warnings);
    await db
      .insert(processedMessages)
      .values({ userId: user.id, integrationId: integ.id, messageId: m.id, threadId: m.threadId, rfcMessageId: parsed.messageId, subject: parsed.subject.slice(0, 300), sender: parsed.from.address, sentAt: parsed.date, classification: ex.classification, itemsFound: ex.candidates.length })
      .onConflictDoNothing();
    processed++;
  }
  const out = await applyResult(db, user, integ, { candidates, warnings }, `Gmail sync ${DateTime.now().setZone(ctx.tz).toFormat("LLL d, h:mm a")}`, { bulk: firstSync });
  return { ...out, stats: { ...out.stats, messagesMatched: ids.length, messagesProcessed: processed, apiCalls: client.calls }, cursor: { ...integ.cursor, lastSyncEpoch: startedEpoch, lastQuery: q }, secretEnc: newSecret };
}

/**
 * Recovery after a restart or crash: a source left in "syncing" with an expired lease goes back to its
 * previous health, its orphaned run is closed, and it becomes due again (if it syncs automatically).
 * Without this, the scheduler skipped such sources forever.
 */
export async function recoverInterruptedSyncs(db: DB, now = new Date()): Promise<number> {
  const rows = await db
    .update(integrations)
    .set({
      status: sql`CASE WHEN ${integrations.lastSyncStatus} = 'error' THEN 'error' ELSE 'connected' END`,
      lockedUntil: null,
      lastError: INTERRUPTED,
      // Due now, unless the user turned automatic sync off (then the next manual Sync picks it up).
      nextSyncAt: sql`CASE WHEN ${integrations.autoSync} AND ${integrations.nextSyncAt} IS NOT NULL THEN least(${integrations.nextSyncAt}, ${now}) ELSE ${integrations.nextSyncAt} END`,
      updatedAt: now,
    })
    .where(and(eq(integrations.status, "syncing"), or(isNull(integrations.lockedUntil), lt(integrations.lockedUntil, now))))
    .returning({ id: integrations.id });
  await db
    .update(syncRuns)
    .set({ status: "error", error: "Interrupted: the server stopped during this sync.", finishedAt: now })
    .where(and(eq(syncRuns.status, "running"), lt(syncRuns.startedAt, new Date(now.getTime() - SYNC_LEASE_MS))));
  return rows.length;
}

/** Background: sync every integration whose nextSyncAt has passed. */
export async function runDueSyncs(db: DB, now = new Date(), limit = 10): Promise<number> {
  await recoverInterruptedSyncs(db, now);
  const due = await db
    .select({ id: integrations.id, userId: integrations.userId })
    .from(integrations)
    .innerJoin(users, eq(users.id, integrations.userId))
    .where(
      and(
        eq(integrations.autoSync, true),
        // A "syncing" row with an expired lease is an interrupted sync, not a running one.
        or(inArray(integrations.status, ["connected", "error"]), and(eq(integrations.status, "syncing"), lt(integrations.lockedUntil, now))),
        lte(integrations.nextSyncAt, now),
        or(isNull(integrations.lockedUntil), lt(integrations.lockedUntil, now)),
        eq(users.isDemo, false),
      ),
    )
    .orderBy(integrations.nextSyncAt)
    .limit(limit);
  for (const d of due) await runSync(db, d.id, d.userId, "auto");
  return due.length;
}

export async function gmailLabels(db: DB, userId: string, id: string) {
  const i = await owned(db, userId, id);
  if (i.kind !== "gmail") throw new ApiError(400, "Not a Gmail integration.");
  const cfg = googleOAuthConfig();
  let tokens = decryptJson<GmailTokens>(i.secretEnc);
  if (!cfg || !tokens) throw new ApiError(400, "Gmail not connected.");
  const client = new GmailClient(
    async () => {
      if (tokens!.expiresAt < Date.now() + 60_000 && tokens!.refreshToken) tokens = await refreshGmailToken(cfg, tokens!.refreshToken);
      return tokens!.accessToken;
    },
    async () => null,
  );
  const r = await client.listLabels();
  return (r.labels ?? []).filter((l) => l.type === "user").map((l) => l.name);
}

export async function processedMessageLog(db: DB, userId: string, id: string) {
  await owned(db, userId, id);
  return db
    .select({ subject: processedMessages.subject, sender: processedMessages.sender, sentAt: processedMessages.sentAt, classification: processedMessages.classification, itemsFound: processedMessages.itemsFound, processedAt: processedMessages.processedAt })
    .from(processedMessages)
    .where(and(eq(processedMessages.integrationId, id), eq(processedMessages.userId, userId)))
    .orderBy(desc(processedMessages.processedAt))
    .limit(50);
}

export async function sourceCounts(db: DB, userId: string) {
  return db
    .select({ sourceType: taskSources.sourceType, n: sql<number>`count(distinct ${taskSources.taskId})::int` })
    .from(taskSources)
    .where(and(eq(taskSources.userId, userId), isNull(taskSources.removedAt)))
    .groupBy(taskSources.sourceType);
}
