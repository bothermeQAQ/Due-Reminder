/**
 * Integrations: connection lifecycle, real status reporting, and the sync runner.
 * Secrets (feed URLs, tokens) are encrypted at rest and never leave the server; DTOs only carry a
 * masked target.
 */
import { aiAllowed } from "../intelligence/consent";
import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import { integrations, oauthStates, processedMessages, syncRuns, taskSources, tasks, userSettings, users, type Integration, type User } from "../db/schema";
import { ApiError } from "../errors";
import { decryptJson, encryptJson, randomToken } from "../security/crypto";
import { UnsafeUrlError } from "../security/safe-fetch";
import { fetchIcsFeed, FeedAuthError, normalizeFeedUrl, parseIcs } from "../adapters/canvas-ics";
import { CanvasAuthError, CanvasClient, canvasAuthorizeUrl, canvasExchangeCode, canvasOAuthConfigs, canvasRefresh, canvasRevoke, normalizeCanvasBaseUrl, syncCanvasApi, type CanvasOAuthTokens } from "../adapters/canvas-api";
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
import { extractFromDocuments, fetchSource, isScheduleSheetUrl, googleSheetCsvUrl, parseGithubUrl, SourceAccessError, type WebDocument } from "../adapters/web";
import { adoptRenamedSources, findMissing, markMissingAsRemoved } from "../engine/ingest";
import { semanticConfig, semanticStatus } from "../intelligence";
import { reconcileSemantic } from "../intelligence/merge";
import { attachPublicSource, FRESH_MS, fetchShared, linkOffering, shareableUrl, type SharedFetch, type SourceVersion } from "../intelligence/public-sources";
import { ensureRun, materializeRun, toSourceDocuments } from "../intelligence/service";

/**
 * When a snapshot suddenly drops many items (5+, or 2+ that are over a quarter of what it had), wait
 * for this much confirmation before removing them.
 */
const MASS_REMOVAL = { minItems: 5, share: 0.25, confirmations: 3, minHours: 6 };
import { queueNotification } from "../notifications/queue";
import type { AdapterResult, Candidate } from "../core/types";
import { detectTermName } from "../core/terms";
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
  void feedUrlMasked;
  const interrupted = isInterrupted(i);
  return {
    id: i.id,
    kind: i.kind,
    label: i.label,
    // Never show "Syncing now…" for a sync that is no longer running.
    status: (interrupted ? (i.lastSyncStatus === "error" ? "error" : "connected") : i.status) as IntegrationDTO["status"],
    target: i.kind === "canvas_ics" ? (i.config.host as string) ?? null : (i.config.baseUrl as string) ?? (i.config.email as string) ?? (i.config.url as string) ?? null,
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
      config: { host },
      secretEnc: encryptJson({ url }),
      nextSyncAt: new Date(),
    })
    .returning();
  // Remember where this student's Canvas is, for "Open Canvas Calendar" links later.
  if (/\/feeds\/calendars\//.test(url)) {
    await db.update(userSettings).set({ canvasDomain: host }).where(and(eq(userSettings.userId, user.id), isNull(userSettings.canvasDomain)));
  }
  await runSync(db, row.id, user.id, "connect").catch(() => {});
  return (await listIntegrations(db, user.id)).find((i) => i.id === row.id)!;
}

/**
 * Personal Canvas access tokens are no longer accepted: Canvas's terms reserve API access for keys the
 * institution issues. Connections made earlier keep syncing until the student disconnects them.
 */
export async function connectCanvasToken(): Promise<never> {
  throw new ApiError(410, "Canvas access tokens are no longer accepted. Use the Calendar Feed.", "token_retired");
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
  if (!cfg) throw new ApiError(400, "Gmail isn't available yet.", "configuration_required");
  const { verifier, challenge } = pkcePair();
  const state = await createState(db, user.id, "gmail", verifier);
  return gmailAuthorizeUrl(cfg, state, challenge);
}

export async function finishGmailOAuth(db: DB, user: User, code: string, state: string): Promise<string> {
  const cfg = googleOAuthConfig();
  if (!cfg) throw new ApiError(400, "Gmail isn't available yet.");
  const st = await consumeState(db, user.id, state, "gmail");
  const tokens = await exchangeGmailCode(cfg, code, st.codeVerifier!);
  const client = new GmailClient(async () => tokens.accessToken, async () => null);
  const profile = await client.getProfile();
  const email = profile.emailAddress.trim().toLowerCase();
  const all = await db.select().from(integrations).where(and(eq(integrations.userId, user.id), eq(integrations.kind, "gmail")));
  // Only a connection for the *same* Google account is updated. A different account is a different
  // mailbox: it must not inherit the old account's refresh token, "read up to" point or read-message
  // list (that mixed two mailboxes and skipped the new one's history).
  const same = all.find((i) => String(i.config.email ?? "").toLowerCase() === email);
  const prev = same ? decryptJson<GmailTokens>(same.secretEnc) : null;
  const refreshToken = tokens.refreshToken ?? prev?.refreshToken;
  if (!refreshToken) throw new ApiError(400, "Google didn't grant offline access, so Due Reminder couldn't keep syncing. Remove Due Reminder at myaccount.google.com/permissions and connect again.", "no_refresh_token");
  const filters: GmailFilters = (same?.config.filters as GmailFilters | undefined) ?? (all[0]?.config.filters as GmailFilters | undefined) ?? { ...DEFAULT_GMAIL_FILTERS };
  const values = {
    status: "connected",
    label: `Gmail (${profile.emailAddress})`,
    config: { ...(same?.config ?? {}), email: profile.emailAddress, filters, scope: tokens.scope ?? null },
    secretEnc: encryptJson({ ...tokens, refreshToken }),
    lastError: null,
    nextSyncAt: new Date(),
    consecutiveFailures: 0,
    lockedUntil: null,
    updatedAt: new Date(),
  };
  if (same) {
    await db.update(integrations).set(values).where(eq(integrations.id, same.id));
    return same.id;
  }
  return (await db.insert(integrations).values({ userId: user.id, kind: "gmail", cursor: {}, ...values }).returning())[0].id;
}

/** Schools whose Canvas administrators issued a developer key; empty until one does. No secrets. */
export function canvasInstitutions(): Array<{ baseUrl: string; name: string }> {
  return canvasOAuthConfigs().map((c) => ({ baseUrl: c.baseUrl, name: c.name?.trim() || new URL(c.baseUrl).host }));
}

const canvasRedirectUri = () => `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/api/integrations/canvas/oauth/callback`;

export async function startCanvasOAuth(db: DB, user: User, baseUrlRaw: string): Promise<string> {
  const baseUrl = normalizeCanvasBaseUrl(baseUrlRaw);
  const cfg = canvasOAuthConfigs().find((c) => c.baseUrl === baseUrl);
  if (!cfg) throw new ApiError(400, "Canvas sign-in isn't available for this school yet. Use the Calendar Feed.", "awaiting_approval");
  const state = await createState(db, user.id, `canvas:${baseUrl}`, null);
  return canvasAuthorizeUrl(cfg, canvasRedirectUri(), state);
}

/** Store the grant (encrypted). Reconnecting the same Canvas updates the existing connection, so its tasks stay linked. */
export async function finishCanvasOAuth(db: DB, user: User, code: string, state: string): Promise<string> {
  const st = await consumeState(db, user.id, state, "canvas:");
  const baseUrl = st.provider.slice("canvas:".length);
  const cfg = canvasOAuthConfigs().find((c) => c.baseUrl === baseUrl);
  if (!cfg) throw new ApiError(400, "Canvas sign-in isn't available for this school anymore.");
  const tokens = await canvasExchangeCode(cfg, code, canvasRedirectUri());
  const label = `Canvas (${cfg.name?.trim() || new URL(baseUrl).host})`;
  const values = { label, status: "connected", config: { baseUrl, mode: "oauth" }, secretEnc: encryptJson(tokens), lastError: null, consecutiveFailures: 0, nextSyncAt: new Date(), updatedAt: new Date() };
  const existing = (await db.select().from(integrations).where(and(eq(integrations.userId, user.id), eq(integrations.kind, "canvas_api")))).find((i) => i.config.baseUrl === baseUrl);
  if (existing) {
    const old = decryptJson<{ mode: string; accessToken: string }>(existing.secretEnc);
    await db.update(integrations).set(values).where(eq(integrations.id, existing.id));
    if (old?.mode === "oauth" && old.accessToken !== tokens.accessToken) await canvasRevoke(cfg, old.accessToken);
    return existing.id;
  }
  const [row] = await db.insert(integrations).values({ userId: user.id, kind: "canvas_api", ...values }).returning();
  return row.id;
}

/** Revoke a Canvas OAuth grant on Canvas itself; personal tokens can only be deleted by the student in Canvas. */
async function revokeCanvasIntegration(i: Integration): Promise<boolean> {
  const secret = decryptJson<{ mode: string } & Partial<CanvasOAuthTokens>>(i.secretEnc);
  if (i.kind !== "canvas_api" || secret?.mode !== "oauth" || !secret.accessToken) return false;
  const cfg = canvasOAuthConfigs().find((c) => c.baseUrl === i.config.baseUrl);
  if (!cfg) return false;
  let token = secret.accessToken;
  if (secret.expiresAt && secret.expiresAt < Date.now() + 60_000 && secret.refreshToken) {
    token = (await canvasRefresh(cfg, secret.refreshToken).catch(() => null))?.accessToken ?? token;
  }
  return canvasRevoke(cfg, token);
}

/** Before an account is deleted. */
export async function revokeCanvasGrants(db: DB, userId: string): Promise<void> {
  const rows = await db.select().from(integrations).where(and(eq(integrations.userId, userId), eq(integrations.kind, "canvas_api")));
  for (const r of rows) await revokeCanvasIntegration(r);
}

export async function addWebSource(db: DB, user: User, url: string, course?: { code?: string | null; name?: string | null }, opts: { sheet?: boolean } = {}): Promise<{ integration: IntegrationDTO; taskTitles: string[]; batchId: string | null; found: number; added: number; updated: number; toReview: number; error: string | null }> {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new ApiError(400, "Enter a full URL starting with https://");
  }
  const sheet = isScheduleSheetUrl(u.toString());
  if (opts.sheet && !sheet) throw new ApiError(400, "Paste a Google Sheets link (Share → Copy link) or a link to a CSV or TSV file.");
  const count = (await db.select({ id: integrations.id }).from(integrations).where(and(eq(integrations.userId, user.id), eq(integrations.kind, "web")))).length;
  if (count >= 20) throw new ApiError(400, "You can monitor up to 20 websites and sheets.");
  const code = course?.code?.trim();
  const label = googleSheetCsvUrl(u.toString())
    ? `Google Sheet${code ? ` · ${code}` : ""}`
    : u.host === "github.com" ? `GitHub: ${u.pathname.slice(1)}` : `${u.host}${u.pathname}`;
  const [row] = await db
    .insert(integrations)
    .values({ userId: user.id, kind: "web", label: label.slice(0, 100), status: "connected", config: { url: u.toString(), course: course ?? null, reviewed: false, ...(sheet ? { sheet: true } : {}) }, autoSync: !user.isDemo, nextSyncAt: null })
    .returning();
  const r = await runSync(db, row.id, user.id, "connect");
  return {
    integration: (await listIntegrations(db, user.id)).find((i) => i.id === row.id)!,
    // In date order, the way the student will meet them; undated ones last.
    taskTitles: (await db.selectDistinct({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt, startAt: tasks.startAt }).from(taskSources)
      .innerJoin(tasks, eq(tasks.id, taskSources.taskId))
      .where(and(eq(taskSources.integrationId, row.id), eq(tasks.userId, user.id), isNull(tasks.deletedAt), isNull(taskSources.removedAt))))
      .sort((a, b) => ((a.dueAt ?? a.startAt)?.getTime() ?? Infinity) - ((b.dueAt ?? b.startAt)?.getTime() ?? Infinity) || a.title.localeCompare(b.title))
      .map((task) => task.title),
    batchId: r.batchId ?? null,
    found: r.stats.found ?? 0,
    added: r.stats.created ?? 0,
    updated: r.stats.updated ?? 0,
    toReview: r.stats.toReview ?? 0,
    error: r.status === "error" ? r.error ?? null : null,
  };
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
  if (i.kind === "canvas_api") revoked = await revokeCanvasIntegration(i);
  let deletedTasks = 0;
  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    // Lock the row first: a sync writing right now finishes before this, or (lease gone) writes nothing.
    await tx.select({ id: integrations.id }).from(integrations).where(eq(integrations.id, id)).for("update");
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
  if (e instanceof UnsafeUrlError || e instanceof ConfigError || e instanceof SourceAccessError) return { status: "configuration_required", message: e.message, auth: false };
  const message = e instanceof Error && !("query" in e) && !e.message.startsWith("Failed query:") ? e.message.slice(0, 500) : "Sync failed. Try again.";
  return { status: "error", message, auth: false };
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
  // The lease time is this run's fencing token: every write below only happens while it still holds it.
  const lease = leased.lockedUntil!;
  const ours = and(eq(integrations.id, integrationId), eq(integrations.lockedUntil, lease));
  const [run] = await db.insert(syncRuns).values({ userId, integrationId, trigger, status: "running" }).returning();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  const ctx = await userContext(db, user);
  try {
    const out = await syncByKind(db, user, leased, ctx, trigger);
    const interval = Math.max(15, ctx.settings.syncIntervalMinutes || 60);
    const done = await db
      .update(integrations)
      .set({
        status: "connected",
        lastSyncedAt: new Date(),
        lastSyncStatus: "ok",
        lastError: out.warnings.length ? out.warnings.slice(0, 3).join(" ") : null,
        consecutiveFailures: 0,
        nextSyncAt: ctx.settings.syncIntervalMinutes > 0 ? new Date(Date.now() + (out.continueSoon ? 2 : interval) * 60 * 1000) : null,
        lockedUntil: null,
        cursor: out.cursor ?? leased.cursor,
        secretEnc: out.secretEnc ?? leased.secretEnc,
        ...(out.config ? { config: out.config } : out.configPatch ? { config: sql`${integrations.config} || ${JSON.stringify(out.configPatch)}::jsonb` } : {}),
        updatedAt: new Date(),
      })
      .where(ours)
      .returning({ id: integrations.id });
    if (!done.length) throw new LeaseLostError();
    await db.update(syncRuns).set({ status: "ok", stats: out.stats, finishedAt: new Date() }).where(eq(syncRuns.id, run.id));
    return { status: "ok", stats: out.stats, batchId: out.batchId, warnings: out.warnings };
  } catch (e) {
    if (e instanceof LeaseLostError) {
      // A newer sync owns this source now; its status is the true one. Only close this run's record.
      await db.update(syncRuns).set({ status: "error", error: e.message, finishedAt: new Date() }).where(and(eq(syncRuns.id, run.id), eq(syncRuns.status, "running")));
      return { status: "busy", stats: {}, error: e.message };
    }
    const c = classify(e);
    const failures = leased.consecutiveFailures + 1;
    const backoffMin = Math.min(24 * 60, 15 * 2 ** Math.min(failures, 6));
    const failed = await db
      .update(integrations)
      // Retry with backoff, unless it needs the student (reconnect) or they sync manually.
      .set({ status: c.status, lastSyncStatus: "error", lastError: c.message, consecutiveFailures: failures, lockedUntil: null, nextSyncAt: c.auth || ctx.settings.syncIntervalMinutes === 0 ? null : new Date(Date.now() + backoffMin * 60 * 1000), updatedAt: new Date() })
      .where(ours)
      .returning({ id: integrations.id });
    await db.update(syncRuns).set({ status: "error", error: c.message, finishedAt: new Date() }).where(eq(syncRuns.id, run.id));
    if (!failed.length) return { status: "busy", stats: {}, error: c.message };
    if (c.auth || failures === 3) {
      await queueNotification(db, userId, {
        kind: "sync_error",
        title: c.auth ? `Reconnect ${leased.label}` : `Sync problem: ${leased.label}`,
        body: c.auth ? `${c.message} Your existing tasks are kept; reconnect to resume updates.` : `${c.message} We'll keep retrying automatically.`,
        url: "/sources",
        dedupeKey: `sync_error:${integrationId}:${c.status}:${DateTime.now().toISODate()}`,
      });
    }
    return { status: "error", stats: {}, error: c.message };
  }
}

interface KindOutput {
  stats: Record<string, number>;
  warnings: string[];
  /** More work is waiting (e.g. a Gmail backlog): run again in a couple of minutes. */
  continueSoon?: boolean;
  batchId?: string | null;
  cursor?: Record<string, unknown>;
  secretEnc?: string;
  /** Written only when set, so a sync never overwrites a change the student made while it ran. */
  config?: Record<string, unknown>;
  /** Keys merged into the stored config, leaving the rest as it is now. */
  configPatch?: Record<string, unknown>;
}

/**
 * Inside the write transaction: lock this source's row and check the sync still holds its lease.
 * A sync that outlived its lease (it was recovered, and a newer sync may already have written) must
 * not write its older view of the source over the newer one.
 */
async function assertLease(tx: DB, integrationId: string, lease: Date) {
  const [row] = await tx.select({ id: integrations.id }).from(integrations).where(and(eq(integrations.id, integrationId), eq(integrations.lockedUntil, lease))).for("update");
  if (!row) throw new LeaseLostError();
}

class LeaseLostError extends Error {
  constructor() {
    super("This sync took too long and was replaced by a newer one; its results were discarded.");
  }
}

interface PendingRemoval {
  /** Items missing from every sync since `since`. */
  ids: string[];
  since: string;
  seen: number;
}

async function applyResult(db: DB, user: User, integ: Integration, r: AdapterResult, label: string, opts: { bulk: boolean; forceReview?: boolean; lease: Date; alsoWrite?: (tx: DB) => Promise<void> }): Promise<KindOutput> {
  const sourceType = r.candidates[0]?.sourceType ?? (integ.kind === "web" ? "web" : integ.kind === "gmail" ? "gmail" : (integ.kind as "canvas_ics"));
  // Everything this sync writes happens in one transaction that holds the source's lease.
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    await assertLease(tx, integ.id, opts.lease);
    // An item now known under a new id still holds its old one until the student's task moves to it.
    const claimed = r.candidates.flatMap((c) => c.previousExternalIds ?? []);
    if (r.snapshotIds && !opts.forceReview) await adoptRenamedSources(tx, user.id, { integrationId: integ.id, sourceType, candidates: r.candidates, seenExternalIds: [...r.snapshotIds, ...claimed] });
    const routed = await routeCandidates(tx, user.id, r.candidates, { integrationId: integ.id, sourceType, label, bulk: opts.bulk, forceReview: opts.forceReview });
    let removed = 0;
    const warnings = [...r.warnings];
    let cursor: Record<string, unknown> | undefined;
    if (r.snapshotIds && !opts.forceReview) {
      const args = { integrationId: integ.id, sourceType, seenExternalIds: [...r.snapshotIds, ...claimed], seenUids: r.snapshotUids, window: r.snapshotWindow };
      const { missing, tracked } = await findMissing(tx, user.id, args);
      // A sudden large drop (an empty, truncated or partial feed during Canvas maintenance) is not
      // trusted on one sync. Only items missing from *every* sync over several hours are removed, so a
      // feed that returns a different partial list each time never removes something it still shows.
      const suspicious = missing.length >= MASS_REMOVAL.minItems || (missing.length >= 2 && missing.length > tracked * MASS_REMOVAL.share);
      const pending = integ.cursor.pendingRemoval as PendingRemoval | undefined;
      const now = Date.now();
      if (suspicious) {
        const missingNow = missing.map((m) => m.externalId);
        const still = Array.isArray(pending?.ids) ? pending.ids.filter((id) => missingNow.includes(id)) : [];
        const next: PendingRemoval = still.length ? { ids: still, since: pending!.since, seen: pending!.seen + 1 } : { ids: missingNow, since: new Date(now).toISOString(), seen: 1 };
        if (next.seen >= MASS_REMOVAL.confirmations && now - Date.parse(next.since) >= MASS_REMOVAL.minHours * 3600_000) {
          removed = await markMissingAsRemoved(tx, user.id, { ...args, notify: true, only: next.ids });
          cursor = { ...integ.cursor, pendingRemoval: undefined };
        } else {
          warnings.push(`${missing.length} of ${tracked} items are suddenly missing from this source. Nothing was removed; if they were really deleted, they’ll be marked removed after it stays that way for a few hours.`);
          cursor = { ...integ.cursor, pendingRemoval: next };
        }
      } else {
        removed = await markMissingAsRemoved(tx, user.id, { ...args, notify: true });
        if (pending) cursor = { ...integ.cursor, pendingRemoval: undefined };
      }
    }
    await opts.alsoWrite?.(tx);
    return {
      stats: { found: r.candidates.length, applied: routed.applied, created: routed.created, updated: routed.updated, conflicts: routed.conflicts, toReview: routed.review, removed },
      warnings,
      batchId: routed.batchId,
      cursor,
    };
  });
}

async function syncByKind(db: DB, user: User, integ: Integration, ctx: Awaited<ReturnType<typeof userContext>>, trigger: string): Promise<KindOutput> {
  const firstSync = !integ.lastSyncedAt;
  const lease = integ.lockedUntil!;
  if (integ.kind === "canvas_ics") {
    const secret = decryptJson<{ url: string }>(integ.secretEnc);
    if (!secret?.url) throw new ConfigError("Feed URL missing — reconnect the calendar feed.");
    const body = await fetchIcsFeed(secret.url);
    const r = parseIcs(body, { timezone: ctx.tz, courseTimezone: ctx.term?.timezone, includeAllEvents: !!integ.config.includeAllEvents });
    return applyResult(db, user, integ, r, integ.label, { bulk: firstSync, lease });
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
    const r = await syncCanvasApi(client, baseUrl, { timezone: ctx.tz, term: ctx.term, minimal: secret.mode === "oauth" });
    const out = await applyResult(db, user, integ, r, integ.label, { bulk: firstSync, lease });
    return { ...out, secretEnc: newSecret };
  }
  if (integ.kind === "gmail") return syncGmail(db, user, integ, ctx, firstSync, lease);
  if (integ.kind === "web") {
    const url = integ.config.url as string;
    const course = (integ.config.course as { code?: string; name?: string } | null) ?? null;
    const sheet = !!integ.config.sheet;
    const fetcher = () => fetchSource(url, { table: sheet });
    // A public page is fetched once for everyone who follows it; a private link is fetched for this student only.
    const canonical = shareableUrl(url, { sheet });
    const publicSourceId = canonical ? await attachPublicSource(db, integ.id, canonical, parseGithubUrl(url) ? "github" : "web") : null;
    const src: SharedFetch = publicSourceId
      ? await fetchShared(db, publicSourceId, fetcher, { maxAgeMs: trigger === "auto" ? FRESH_MS.auto : FRESH_MS.manual })
      : { ...(await fetcher()), version: null, reused: false };
    const hashes = Object.fromEntries(src.docs.map((d) => [d.viewUrl, d.contentHash]));
    const prev = (integ.cursor.hashes as Record<string, string> | undefined) ?? {};
    const changedDocs = src.docs.filter((d) => prev[d.viewUrl] !== d.contentHash).length;
    const sourceType = src.kind === "github" ? "github" : "web";
    const r = extractFromDocuments(src.docs, { timezone: ctx.courseTz, term: ctx.term, course, sourceType }, { repoName: src.repoName });
    r.warnings.push(...src.warnings);
    if (publicSourceId && src.version) await linkOffering(db, publicSourceId, r.detected, ctx.settings.school ?? null);
    // The page now describes another term (a course site reused next quarter): its items are not this
    // term's, so nothing is applied or removed until the student reviews the page again.
    const termBefore = (integ.cursor.detected as { termName?: string | null } | undefined)?.termName ?? null;
    const rollover = !!(termBefore && r.detected.termName && termBefore !== r.detected.termName);
    if (rollover) r.warnings.unshift(`This page now shows ${r.detected.termName}.`);
    // A page first added while it names another term than the student's is reviewed before anything is applied.
    const studentTerm = ctx.term ? detectTermName(ctx.term.name) : null;
    const otherTerm = firstSync && !!(r.detected.termName && studentTerm && r.detected.termName !== studentTerm);
    if (otherTerm) r.warnings.unshift(`This page shows ${r.detected.termName}.`);
    // Waiting for the student since a sync that saw another term.
    const held = !firstSync && !integ.config.reviewed;
    const forceReview = rollover || otherTerm || held;
    const semantic = await semanticForSubscriber(db, user, ctx, {
      publicSourceId,
      integrationId: integ.id,
      version: src.version,
      docs: src.docs,
      prefix: url,
      sourceType,
      course: r.detected.courseCode || course?.name ? { code: r.detected.courseCode ?? undefined, name: course?.name ?? undefined } : undefined,
      courseCode: r.detected.courseCode,
      label: integ.label,
    });
    // A complete reading of this content decides what the sync applies; the rules give identity and
    // are the fallback. Rule-based items the reading didn't confirm are kept as they are, not removed.
    let retained: string[] = [];
    if (semantic.candidates.length) ({ candidates: r.candidates, retained } = reconcileSemantic(r.candidates, semantic.candidates));
    // An empty extraction may be a temporary maintenance or sign-in page, not a deleted schedule.
    if (!r.candidates.length) {
      r.warnings.unshift(firstSync
        ? "No deadlines found. Check that the course schedule is visible without signing in."
        : "No deadlines found during this sync. Previously imported tasks were kept. Check whether the course schedule is still visible without signing in.");
    }
    if (!r.candidates.length || src.warnings.length) delete r.snapshotIds;
    else {
      r.snapshotIds = [...r.candidates.map((c) => c.externalId), ...retained];
      // Items an earlier semantic reading found stay until a reading of the current content says otherwise.
      if (!semantic.current) r.snapshotIds.push(...(await trackedSemanticIds(db, user.id, integ.id)));
    }
    // Like any other source, a page's items are routed from its first sync: what the rules read with
    // confidence is added, and only what needs the student goes to Review.
    const out = await applyResult(db, user, integ, r, `${integ.label}${trigger === "connect" ? "" : " (update)"}`, { bulk: firstSync, forceReview, lease });
    const reviewed = !(rollover || otherTerm || held);
    return {
      ...out,
      stats: { ...out.stats, pages: src.docs.length, changedPages: changedDocs, ...(src.reused ? { reused: 1 } : {}) },
      cursor: { ...(out.cursor ?? integ.cursor), hashes, detected: r.detected },
      ...(reviewed !== !!integ.config.reviewed ? { configPatch: { reviewed } } : {}),
    };
  }
  throw new ConfigError(`Unknown integration kind ${integ.kind}`);
}

/**
 * What a semantic reading of a public source adds for this student: only when the server has
 * semantic extraction, the student turned AI help on, and a reading of this exact content under
 * this student's term and time zone has finished. A reading not yet done is queued, and the sync
 * goes ahead with the rule-based results.
 */
async function semanticForSubscriber(
  db: DB,
  user: User,
  ctx: Awaited<ReturnType<typeof userContext>>,
  p: { integrationId: string; publicSourceId: string | null; version: SourceVersion | null; docs: WebDocument[]; prefix: string; sourceType: "web" | "github"; course?: Candidate["course"]; courseCode: string | null; label: string },
): Promise<{ candidates: Candidate[]; current: boolean }> {
  const none = { candidates: [], current: false };
  if (!p.publicSourceId || !p.version || user.isDemo || !aiAllowed(ctx.settings)) return none;
  const config = semanticConfig();
  if (!semanticStatus(config).available) return none;
  const run = await ensureRun(db, { scope: "public", requestedByIntegrationId: p.integrationId, sourceId: p.publicSourceId, sourceVersionId: p.version.id, contentHash: p.version.contentHash, context: { timezone: ctx.courseTz, term: ctx.term, courseCode: p.courseCode } }, config);
  if (run.status !== "succeeded") return none;
  return { candidates: materializeRun(run, toSourceDocuments(p.docs), { sourceType: p.sourceType, externalIdPrefix: p.prefix, course: p.course, sourceLabel: p.label }), current: true };
}

async function trackedSemanticIds(db: DB, userId: string, integrationId: string): Promise<string[]> {
  const rows = await db
    .select({ externalId: taskSources.externalId })
    .from(taskSources)
    .where(and(eq(taskSources.userId, userId), eq(taskSources.integrationId, integrationId), isNull(taskSources.removedAt), sql`${taskSources.externalId} like ${"%:sem:%"}`));
  return rows.map((r) => r.externalId);
}

async function syncGmail(db: DB, user: User, integ: Integration, ctx: Awaited<ReturnType<typeof userContext>>, firstSync: boolean, lease: Date): Promise<KindOutput> {
  const cfg = googleOAuthConfig();
  if (!cfg) throw new ConfigError("Gmail isn't available right now.");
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
  // Every match is listed (ids only, 500 per page). Gmail returns newest first.
  const maxList = Number(process.env.GMAIL_MAX_LIST ?? 2000);
  const listed = await client.listMessageIds(q, maxList + 1);
  const truncated = listed.length > maxList;
  const ids = listed.slice(0, maxList);
  const seen = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500).map((x) => x.id);
    for (const r of await db.select({ id: processedMessages.messageId }).from(processedMessages).where(and(eq(processedMessages.integrationId, integ.id), inArray(processedMessages.messageId, chunk)))) seen.add(r.id);
  }
  // Oldest first, so a later extension is applied after the original announcement. A run reads a
  // bounded number of messages; the rest wait for the next run (which is scheduled soon).
  const unseen = [...ids].reverse().filter((m) => !seen.has(m.id));
  const perRun = Number(process.env.GMAIL_MAX_PER_RUN ?? 150);
  const batch = unseen.slice(0, perRun);
  const remaining = unseen.length - batch.length;
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  const processedRows: Array<typeof processedMessages.$inferInsert> = [];
  for (const m of batch) {
    // A network/API failure aborts the run before anything is marked processed (nothing is lost).
    const raw = await client.getRaw(m.id);
    try {
      const parsed = await parseRawEmail(Buffer.from(raw.raw, "base64url"));
      const ex = extractFromEmail(parsed, {
        sourceType: "gmail",
        messageKey: `gmail:${m.id}`,
        timezone: ctx.courseTz,
        term: ctx.term,
        monitoredCourses: filters.courses.length ? filters.courses : undefined,
        sourceUrl: gmailWebLink(parsed.messageId, m.id),
      });
      candidates.push(...ex.candidates.map((c) => ({ ...c, sourceUrl: gmailWebLink(parsed.messageId, m.id), evidenceLocation: { ...(c.evidenceLocation ?? {}), gmailId: m.id } })));
      warnings.push(...ex.warnings);
      processedRows.push({ userId: user.id, integrationId: integ.id, messageId: m.id, threadId: m.threadId, rfcMessageId: parsed.messageId, subject: parsed.subject.slice(0, 300), sender: parsed.from.address, sentAt: parsed.date, classification: ex.classification, itemsFound: ex.candidates.length });
    } catch (e) {
      // One unreadable email must not block every later one: record it and move on.
      warnings.push(`One email couldn't be read and was skipped (${(e as Error).message.slice(0, 80)}).`);
      processedRows.push({ userId: user.id, integrationId: integ.id, messageId: m.id, threadId: m.threadId, classification: "unreadable", itemsFound: 0 });
    }
  }
  // The tasks and the "processed" marks are written together (one transaction): an email is never
  // marked read without its tasks, and a sync that lost its lease writes neither.
  // The initial read of the look-back window can take several runs; all of them are the "first import"
  // (one summary alert, not one per email), until the cursor first advances.
  const initialBacklog = firstSync || typeof integ.cursor.lastSyncEpoch !== "number";
  const out = await applyResult(db, user, integ, { candidates, warnings }, `Gmail sync ${DateTime.now().setZone(ctx.tz).toFormat("LLL d, h:mm a")}`, {
    bulk: initialBacklog,
    lease,
    alsoWrite: async (tx) => {
      if (processedRows.length) await tx.insert(processedMessages).values(processedRows).onConflictDoNothing();
    },
  });
  const complete = !truncated && remaining === 0;
  if (remaining > 0) out.warnings.push(`${remaining} more matching email${remaining === 1 ? "" : "s"} will be read on the next sync.`);
  if (truncated) out.warnings.push(`More than ${maxList} emails match your Gmail filters, so older ones aren't read yet. Narrow the senders or course codes in Filters.`);
  return {
    ...out,
    stats: { ...out.stats, messagesMatched: ids.length, messagesProcessed: batch.length, messagesRemaining: remaining, apiCalls: client.calls },
    // Only move the "read up to" point once everything up to now has been read; otherwise the next run
    // repeats the same window and skips what it already read.
    cursor: complete ? { ...integ.cursor, lastSyncEpoch: startedEpoch, lastQuery: q } : { ...integ.cursor, lastQuery: q },
    secretEnc: newSecret,
    continueSoon: remaining > 0,
  };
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
      // Due now, unless the student syncs this source (or everything) manually; then the next manual
      // Sync picks it up. A source interrupted during its very first sync has no schedule yet: it
      // gets one here too, or it would never be retried.
      nextSyncAt: sql`CASE WHEN ${integrations.autoSync} AND NOT EXISTS (SELECT 1 FROM ${userSettings} WHERE ${userSettings.userId} = ${integrations.userId} AND ${userSettings.syncIntervalMinutes} = 0) THEN least(coalesce(${integrations.nextSyncAt}, ${now}), ${now}) ELSE NULL END`,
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
