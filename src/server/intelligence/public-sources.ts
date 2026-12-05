/**
 * Public course sources: a course website or public repository is fetched once per freshness window
 * and stored as content versions that every student following it reuses.
 *
 * Only genuinely public sources are shared. A link that works as a key (a token in the address, a
 * sheet or document shared by link, a signed URL) stays private to the student who added it: nothing
 * from it is stored in the shared tables, so deleting their account deletes it.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { courseOfferings, integrations, publicSources, sourceVersions } from "../db/schema";
import { isScheduleSheetUrl, type FetchedSource, type WebDocument } from "../adapters/web";

/** How long a stored copy is reused before an automatic sync fetches the source again. A student's own Sync now always fetches. */
export const FRESH_MS = { auto: 20 * 60_000, manual: 0 };
const FETCH_LEASE_MS = 2 * 60_000;

const TRACKING_PARAM = /^(utm_[a-z_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref_src|igshid)$/i;
const SECRET_PARAM = /token|key|secret|sig|signature|auth|access|passw|pass$|session|sess|code|cred|private|verifier|ticket|jwt|bearer|otp|login|user|email|share|invite|expires|x-amz|x-goog/i;
/** Hosts whose links are capabilities (anyone with the link): shared by link, not published. */
const LINK_SHARED_HOST = /(^|\.)(docs\.google\.com|drive\.google\.com|dropbox\.com|dropboxusercontent\.com|sharepoint\.com|onedrive\.live\.com|1drv\.ms|box\.com|notion\.so|notion\.site|icloud\.com|instructure\.com|gradescope\.com|piazza\.com|edstem\.org|campuswire\.com)$/i;

/**
 * The canonical form of a URL that may be shared between students, or null when the URL must stay
 * private (credentials, a key-like parameter, a link-shared document, a learning platform).
 */
export function shareableUrl(raw: string, opts: { sheet?: boolean } = {}): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password || /\/feeds\/calendars\/|\/api\/calendar\/|\.ics$/i.test(u.pathname)) return null;
  if (opts.sheet || isScheduleSheetUrl(raw)) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (LINK_SHARED_HOST.test(host)) return null;
  if (isLocalHost(host) && !(process.env.NODE_ENV === "test" && process.env.DR_TEST_SHARE_LOCAL === "1")) return null;
  for (const k of [...u.searchParams.keys()]) {
    if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
    else if (SECRET_PARAM.test(k)) return null;
  }
  // A long random value is a key whatever its parameter is called.
  for (const [, v] of u.searchParams) if (/^[A-Za-z0-9_\-+/=.]{24,}$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)) return null;
  u.hash = "";
  u.hostname = host;
  if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
  let segments = u.pathname.split("/").filter(Boolean);
  if (host === "github.com" || host === "www.github.com") {
    u.hostname = "github.com";
    // Owner and repository names are case-insensitive on GitHub; paths inside a repository are not.
    segments = segments.map((s, i) => (i < 2 ? s.toLowerCase() : s));
  }
  u.pathname = `/${segments.join("/")}`;
  u.searchParams.sort();
  return u.toString();
}

export function shareableDocuments(docs: WebDocument[]): boolean {
  return docs.every((d) => Boolean(shareableUrl(d.viewUrl) && shareableUrl(d.url)));
}

/** A host only reachable on this machine or a private network: never a public source. */
function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (!h.includes(".") && !h.includes(":")) return true;
  if (/\.(local|localhost|internal|lan|home|test|invalid|example)$/.test(h)) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return h === "::1" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h);
}

/** The shared row for this URL (created on first use) and the subscription's link to it. */
export async function attachPublicSource(db: DB, integrationId: string, canonicalUrl: string, kind: string): Promise<string> {
  await db.insert(publicSources).values({ canonicalUrl, kind }).onConflictDoNothing({ target: publicSources.canonicalUrl });
  const [src] = await db.select({ id: publicSources.id }).from(publicSources).where(eq(publicSources.canonicalUrl, canonicalUrl));
  await db.update(integrations).set({ publicSourceId: src.id }).where(and(eq(integrations.id, integrationId), or(isNull(integrations.publicSourceId), sql`${integrations.publicSourceId} <> ${src.id}`)));
  return src.id;
}

export function versionHash(docs: Array<Pick<WebDocument, "viewUrl" | "contentHash">>): string {
  const lines = docs.map((d) => `${d.viewUrl}\n${d.contentHash}`).sort();
  return createHash("sha256").update(lines.join("\n\n")).digest("hex");
}

export type SourceVersion = typeof sourceVersions.$inferSelect;

export interface SharedFetch extends FetchedSource {
  /** The stored version these documents are; null when this fetch wasn't stored (partial, or another sync held the lease). */
  version: SourceVersion | null;
  /** Reused from the store without fetching. */
  reused: boolean;
}

/**
 * The source's documents, fetched at most once per freshness window across all subscribers. One
 * sync fetches under a lease while the others reuse the stored copy; a failed or partial fetch
 * never replaces the stored copy.
 */
export async function fetchShared(db: DB, sourceId: string, fetcher: () => Promise<FetchedSource>, opts: { maxAgeMs: number; now?: Date }): Promise<SharedFetch> {
  const now = opts.now ?? new Date();
  const [src] = await db.select().from(publicSources).where(eq(publicSources.id, sourceId));
  const current = async () => (src?.currentVersionId ? (await db.select().from(sourceVersions).where(eq(sourceVersions.id, src.currentVersionId)))[0] ?? null : null);
  const reuse = (v: SourceVersion): SharedFetch => ({ docs: v.documents as WebDocument[], warnings: v.warnings, repoName: v.repoName ?? undefined, kind: src.kind as FetchedSource["kind"], partial: false, version: v, reused: true });

  if (src?.lastFetchedAt && now.getTime() - src.lastFetchedAt.getTime() < opts.maxAgeMs) {
    const v = await current();
    if (v && shareableDocuments(v.documents as WebDocument[])) return reuse(v);
  }
  const lease = new Date(now.getTime() + FETCH_LEASE_MS);
  const [claimed] = await db
    .update(publicSources)
    .set({ fetchLeaseUntil: lease })
    .where(and(eq(publicSources.id, sourceId), or(isNull(publicSources.fetchLeaseUntil), lt(publicSources.fetchLeaseUntil, now))))
    .returning({ id: publicSources.id });
  if (!claimed) {
    // Another sync is fetching it right now: read it for this sync only, and let that one store it.
    return { ...(await fetcher()), version: null, reused: false };
  }
  const ours = and(eq(publicSources.id, sourceId), eq(publicSources.fetchLeaseUntil, lease));
  let fetched: FetchedSource;
  try {
    fetched = await fetcher();
  } catch (e) {
    await db
      .update(publicSources)
      .set({ fetchLeaseUntil: null, lastError: (e as Error).message?.slice(0, 300) ?? "Fetch failed.", consecutiveFailures: sql`${publicSources.consecutiveFailures} + 1`, updatedAt: new Date() })
      .where(ours);
    throw e;
  }
  if (fetched.partial || !fetched.docs.length || !shareableDocuments(fetched.docs)) {
    await db.update(publicSources).set({ fetchLeaseUntil: null, updatedAt: new Date() }).where(ours);
    return { ...fetched, version: null, reused: false };
  }
  const contentHash = versionHash(fetched.docs);
  await db
    .insert(sourceVersions)
    .values({ sourceId, contentHash, documents: fetched.docs, warnings: fetched.warnings, repoName: fetched.repoName ?? null, fetchedAt: now })
    .onConflictDoNothing({ target: [sourceVersions.sourceId, sourceVersions.contentHash] });
  const [version] = await db.select().from(sourceVersions).where(and(eq(sourceVersions.sourceId, sourceId), eq(sourceVersions.contentHash, contentHash)));
  await db
    .update(publicSources)
    .set({ currentVersionId: version.id, kind: fetched.kind, lastFetchedAt: now, lastError: null, consecutiveFailures: 0, fetchLeaseUntil: null, updatedAt: new Date() })
    .where(ours);
  return { ...fetched, version, reused: false };
}

/** institution|term|course|section, normalised. The term is always part of it. */
export function offeringKey(p: { institution?: string | null; termName: string; courseCode: string; section?: string | null }): string {
  const n = (s?: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return [n(p.institution), n(p.termName), n(p.courseCode).replace(/\s+/g, ""), n(p.section)].join("|");
}

/**
 * The offering a source currently describes, when both its course and its term are detected in the
 * content. Nothing is guessed: without both, the source has no offering. A page that moves on to the
 * next term gets the new term's offering; the old one is kept as it was.
 */
export async function linkOffering(db: DB, sourceId: string, detected: { courseCode: string | null; termName: string | null }, institution: string | null): Promise<string | null> {
  if (!detected.courseCode || !detected.termName) return null;
  const key = offeringKey({ institution, termName: detected.termName, courseCode: detected.courseCode });
  await db.insert(courseOfferings).values({ offeringKey: key, institution, termName: detected.termName, courseCode: detected.courseCode }).onConflictDoNothing({ target: courseOfferings.offeringKey });
  const [o] = await db.select({ id: courseOfferings.id }).from(courseOfferings).where(eq(courseOfferings.offeringKey, key));
  await db.update(publicSources).set({ offeringId: o.id, updatedAt: new Date() }).where(and(eq(publicSources.id, sourceId), or(isNull(publicSources.offeringId), sql`${publicSources.offeringId} <> ${o.id}`)));
  return o.id;
}
