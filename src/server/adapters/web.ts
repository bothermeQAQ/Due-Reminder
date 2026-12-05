/**
 * Public course websites, GitHub repositories and shared schedule sheets.
 * Only publicly reachable content is read, through the SSRF-safe fetcher. GitHub repositories are
 * crawled via the public REST API (tree listing) + raw.githubusercontent.com for Markdown files that
 * look like course material (README, syllabus, schedule, assignments…). A Google Sheet shared as
 * "Anyone with the link" (or published to the web) is read as CSV, like an uploaded schedule.
 */
import { DateTime } from "luxon";
import { createHash } from "node:crypto";
import { extractDeadlines, pruneRedundantSeries, reconcileSeries, type TextBlock } from "../core/extract";
import { normalizeCourseCode, findCourseCodes } from "../core/normalize";
import { detectTermName } from "../core/terms";
import type { AdapterResult, Candidate, TermInfo } from "../core/types";
import { FetchError, safeFetch } from "../security/safe-fetch";
import { htmlToBlocks, markdownToBlocks } from "./html";
import { parseScheduleTable } from "./schedule-table";

export interface WebDocument {
  url: string;
  /** Human URL (github.com blob) for evidence links. */
  viewUrl: string;
  path?: string;
  title: string | null;
  blocks: TextBlock[];
  contentHash: string;
  /** When the document was last modified (HTTP Last-Modified), if the server says. Never the fetch time. */
  lastModified: string | null;
  /** CSV/TSV text when the source is a schedule sheet rather than a page. */
  table?: string;
}

/** The source exists but Due Reminder may not read it (a sheet that isn't shared, for example). */
export class SourceAccessError extends Error {}

/**
 * A Google Sheets link → the CSV of that tab. Handles edit/view links (with or without a tab id) and
 * "Publish to web" links. Null for anything that isn't a Google Sheet.
 */
export function googleSheetCsvUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "docs.google.com") return null;
  const m = /^\/spreadsheets(?:\/u\/\d+)?\/d\/(e\/)?([\w-]{20,})(?:\/|$)/.exec(u.pathname);
  if (!m) return null;
  const gid = u.searchParams.get("gid") ?? /(?:^#|&)gid=(\d+)/.exec(u.hash)?.[1] ?? null;
  const tab = gid && /^\d+$/.test(gid) ? gid : null;
  if (m[1]) return `https://docs.google.com/spreadsheets/d/e/${m[2]}/pub?output=csv${tab ? `&gid=${tab}&single=true` : ""}`;
  return `https://docs.google.com/spreadsheets/d/${m[2]}/export?format=csv${tab ? `&gid=${tab}` : ""}`;
}

export function isScheduleSheetUrl(raw: string): boolean {
  if (googleSheetCsvUrl(raw)) return true;
  try {
    return /\.(csv|tsv)$/i.test(new URL(raw.trim()).pathname);
  } catch {
    return false;
  }
}

const NOT_SHARED = "Due Reminder can’t open this sheet. In Google Sheets, choose Share → General access → “Anyone with the link” (Viewer), or File → Share → Publish to web, then try again.";

async function fetchTable(link: string, opts: { allowPrivateForTests?: boolean } = {}): Promise<WebDocument> {
  const google = googleSheetCsvUrl(link);
  let res;
  try {
    res = await safeFetch(google ?? link, { maxBytes: 2 * 1024 * 1024, allowedContentTypes: /^text\/(csv|tab-separated-values|plain)$|^application\/(csv|octet-stream)$/, allowPrivateForTests: opts.allowPrivateForTests });
  } catch (e) {
    // An unshared sheet answers with a sign-in page (HTML) or 401/403/404, not the CSV.
    if (e instanceof FetchError && (e.status === undefined ? /content type/i.test(e.message) : e.status >= 400 && e.status < 500)) {
      throw new SourceAccessError(google ? NOT_SHARED : `This link didn’t return a CSV or TSV file (${e.message.replace(/\.$/, "")}).`);
    }
    throw e;
  }
  const body = res.text();
  if (/^\s*</.test(body)) throw new SourceAccessError(google ? NOT_SHARED : "This link returned a web page, not a CSV or TSV file.");
  const u = new URL(link);
  return { url: res.url, viewUrl: link, title: google ? "Google Sheet" : `Schedule: ${u.host}${u.pathname}`.slice(0, 120), blocks: [], contentHash: sha(body), lastModified: lastModifiedOf(res.headers), table: body };
}

function lastModifiedOf(h: Record<string, string>): string | null {
  const v = h["last-modified"];
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

const COURSE_FILE = /(^|\/)(readme|syllabus|schedule|calendar|assignments?|homeworks?|hw\d*|projects?|labs?|exams?|final_project|final-project|deadlines?|due)[^/]*\.(md|markdown)$/i;
const COURSE_DIR = /(^|\/)(assignments?|homeworks?|hw|projects?|labs?|final_project|final-project|exams?)(\/|$)/i;

interface GithubTarget {
  owner: string;
  repo: string;
  branch?: string;
  path?: string;
  kind: "repo" | "tree" | "blob";
}

export function parseGithubUrl(raw: string): GithubTarget | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hostname === "raw.githubusercontent.com") {
    const [owner, repo, branch, ...rest] = u.pathname.split("/").filter(Boolean);
    if (owner && repo && branch) return { owner, repo, branch, path: rest.join("/"), kind: "blob" };
    return null;
  }
  if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
  const [owner, repo, mode, branch, ...rest] = u.pathname.split("/").filter(Boolean);
  if (!owner || !repo) return null;
  const r = repo.replace(/\.git$/, "");
  if (mode === "blob" && branch) return { owner, repo: r, branch, path: rest.join("/"), kind: "blob" };
  if (mode === "tree" && branch) return { owner, repo: r, branch, path: rest.join("/"), kind: "tree" };
  return { owner, repo: r, kind: "repo" };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function ghHeaders(): Record<string, string> {
  const h: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) h.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function fetchMarkdown(owner: string, repo: string, branch: string, path: string): Promise<WebDocument> {
  const url = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const res = await safeFetch(url, { maxBytes: 1024 * 1024, allowedContentTypes: /^text\/(plain|markdown)|application\/octet-stream$/ });
  const md = res.text();
  const { blocks, title } = markdownToBlocks(md);
  return { url, viewUrl: `https://github.com/${owner}/${repo}/blob/${branch}/${path}`, path, title, blocks, contentHash: sha(md), lastModified: lastModifiedOf(res.headers) };
}

export async function fetchGithub(t: GithubTarget, maxFiles = 40): Promise<{ docs: WebDocument[]; warnings: string[]; repoName: string; partial: boolean }> {
  const warnings: string[] = [];
  let branch = t.branch;
  if (!branch || process.env.GITHUB_TOKEN) {
    const info = await safeFetch(`https://api.github.com/repos/${t.owner}/${t.repo}`, { headers: ghHeaders(), allowedContentTypes: /json/ });
    const j = JSON.parse(info.text()) as { default_branch?: string; private?: boolean };
    if (j.private) throw new Error("This repository is private; only public repositories can be imported.");
    branch ??= j.default_branch ?? "main";
  }
  if (t.kind === "blob" && t.path) return { docs: [await fetchMarkdown(t.owner, t.repo, branch, t.path)], warnings, repoName: t.repo, partial: false };
  const tree = await safeFetch(`https://api.github.com/repos/${t.owner}/${t.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, {
    headers: ghHeaders(),
    allowedContentTypes: /json/,
    maxBytes: 5 * 1024 * 1024,
  });
  const j = JSON.parse(tree.text()) as { tree?: Array<{ path: string; type: string; size?: number }>; truncated?: boolean };
  if (j.truncated) warnings.push("Repository tree is large; only part of it was scanned.");
  const prefix = t.path ? t.path.replace(/\/$/, "") + "/" : "";
  const files = (j.tree ?? [])
    .filter((f) => f.type === "blob" && /\.(md|markdown)$/i.test(f.path) && (!prefix || f.path.startsWith(prefix)) && (f.size ?? 0) < 500_000)
    .filter((f) => f.path.split("/").length <= 4)
    .filter((f) => COURSE_FILE.test(f.path) || COURSE_DIR.test(f.path))
    .filter((f) => !/(^|\/)(\.github|node_modules|vendor|\.agents|skills|lectures?\/.+\/)/i.test(f.path))
    .sort((a, b) => score(a.path) - score(b.path));
  if (files.length > maxFiles) warnings.push(`Only the first ${maxFiles} of ${files.length} course files were read.`);
  const docs: WebDocument[] = [];
  let failed = 0;
  for (const f of files.slice(0, maxFiles)) {
    try {
      docs.push(await fetchMarkdown(t.owner, t.repo, branch, f.path));
    } catch (e) {
      failed++;
      warnings.push(`${f.path}: ${(e as Error).message}`);
    }
  }
  // A file that failed to load this time: this copy of the repository is incomplete.
  return { docs, warnings, repoName: t.repo, partial: failed > 0 };
}

function score(p: string): number {
  if (/^readme\.md$/i.test(p)) return 0;
  if (/^syllabus/i.test(p)) return 1;
  if (/schedule|calendar/i.test(p)) return 2;
  if (/assign|homework|hw|project|lab/i.test(p)) return 3 + p.split("/").length;
  return 10 + p.split("/").length;
}

export async function fetchWebPage(url: string, opts: { allowPrivateForTests?: boolean } = {}): Promise<WebDocument> {
  const res = await safeFetch(url, {
    maxBytes: 3 * 1024 * 1024,
    allowedContentTypes: /^(text\/(html|plain|markdown)|application\/xhtml\+xml)$/,
    allowPrivateForTests: opts.allowPrivateForTests,
  });
  const body = res.text();
  const isMd = /markdown/.test(res.contentType) || /\.(md|markdown)$/i.test(new URL(res.url).pathname);
  const isHtml = /html/.test(res.contentType) || /^\s*</.test(body);
  const parsed = isMd ? markdownToBlocks(body) : isHtml ? htmlToBlocks(body) : markdownToBlocks(body);
  return { url: res.url, viewUrl: res.url, title: parsed.title, blocks: parsed.blocks, contentHash: sha(body), lastModified: lastModifiedOf(res.headers) };
}

const ASSIGNMENT_TITLE = /^(?:assignment|homework|hw|project|lab|problem set|pset|quiz|exam|midterm|final(?: project| exam)?|paper|essay|presentation)\b/i;

export interface WebExtractOptions {
  timezone: string;
  term?: TermInfo | null;
  now?: Date;
  course?: { code?: string | null; name?: string | null } | null;
  sourceType: "web" | "github";
}

/** Turn fetched documents into candidates. */
export function extractFromDocuments(docs: WebDocument[], opts: WebExtractOptions, hint?: { repoName?: string }): AdapterResult & { detected: { courseCode: string | null; termName: string | null } } {
  const now = DateTime.fromJSDate(opts.now ?? new Date(), { zone: opts.timezone });
  const allText = docs.slice(0, 3).flatMap((d) => d.blocks.slice(0, 15).map((b) => b.text)).join("\n");
  const courseCode = opts.course?.code ?? normalizeCourseCode(hint?.repoName?.replace(/[-_]/g, " ") ?? "") ?? findCourseCodes(allText)[0] ?? null;
  const termName = detectTermName(allText) ?? (hint?.repoName ? detectTermName(hint.repoName.replace(/-(\d{4})-(fa|wi|sp|su)$/i, " $2$1").replace(/(fa|wi|sp|su)(\d{4})/i, "$1 $2")) : null);
  const candidates: Candidate[] = [];
  const rows: Candidate[] = [];
  const warnings: string[] = [];
  for (const doc of docs) {
    if (doc.table !== undefined) {
      const label = doc.title ?? "Shared schedule";
      const t = parseScheduleTable(doc.table, { reference: now, timezone: opts.timezone, term: opts.term }, label, opts.course?.code ?? opts.course?.name);
      for (const c of t.candidates) {
        rows.push({
          ...c,
          // Scoped to this link, so an uploaded copy of the same sheet stays a separate source.
          externalId: `${doc.viewUrl}#${c.externalId}`,
          seriesKey: c.seriesKey ? `${doc.viewUrl}#${c.seriesKey}` : c.seriesKey,
          url: doc.viewUrl,
          sourceUrl: doc.viewUrl,
          evidenceAt: doc.lastModified,
          evidenceLocation: { ...(c.evidenceLocation ?? {}), url: doc.viewUrl },
          // Clear rows sync like Canvas data; a row with an unclear date waits in Review.
          extractor: c.warnings?.length ? "rules" : "structured",
        });
      }
      warnings.push(...t.warnings);
      continue;
    }
    // A page whose main heading is an assignment ("# Assignment 06: …") lends its title to "Due:" lines.
    const h1 = doc.blocks.find((b) => b.kind === "heading" && (b.level ?? 9) <= 1)?.text ?? doc.title ?? null;
    const defaultTitle = h1 && ASSIGNMENT_TITLE.test(h1) ? h1.replace(/\s+/g, " ").trim() : null;
    const r = extractDeadlines(doc.blocks, {
      reference: now,
      timezone: opts.timezone,
      term: opts.term,
      sourceType: opts.sourceType,
      externalIdPrefix: doc.viewUrl,
      course: courseCode || opts.course?.name ? { code: courseCode ?? undefined, name: opts.course?.name ?? undefined } : undefined,
      defaultTitle,
      sourceUrl: doc.viewUrl,
      sourceLabel: doc.path ? `GitHub: ${doc.path}` : `Web: ${doc.title ?? new URL(doc.viewUrl).host}`,
      // A page's statement dates from when it was last edited, not from when we fetched it; unknown → null.
      evidenceAt: doc.lastModified,
      mode: "document",
      evidenceLocationBase: { url: doc.viewUrl, ...(doc.path ? { path: doc.path } : {}) },
    });
    for (const c of r.candidates) {
      // The H1 of an assignment page is the canonical title when the due line refers to it.
      candidates.push({ ...c, url: c.url ?? doc.viewUrl });
    }
    warnings.push(...r.warnings);
  }
  // A series stated in the syllabus and the items listed on their own pages are the same work.
  reconcileSeries(candidates);
  // A syllabus window and an assignment README can describe the same final project.
  // Prefer the exact deadline only when one matching deadline falls inside that window.
  const pruned = pruneRedundantSeries(candidates).filter((c) => {
    if (c.dateStatus !== "week_only" || !c.startAt || !c.endAt || opts.sourceType !== "github") return true;
    const exact = candidates.filter((other) => other.title.toLowerCase() === c.title.toLowerCase() &&
      other.dueAt && other.dueAt >= c.startAt! && other.dueAt <= c.endAt!);
    return exact.length !== 1;
  });
  const all = [...pruned, ...rows];
  return { candidates: all, snapshotIds: all.map((c) => c.externalId), warnings, detected: { courseCode, termName } };
}

export interface FetchedSource {
  docs: WebDocument[];
  warnings: string[];
  repoName?: string;
  kind: "github" | "web" | "sheet";
  /** Some of the source failed to load this time (not a permanent limit). Never stored as a shared copy. */
  partial?: boolean;
}

export async function fetchSource(url: string, opts: { allowPrivateForTests?: boolean; table?: boolean } = {}): Promise<FetchedSource> {
  if (opts.table || isScheduleSheetUrl(url)) return { docs: [await fetchTable(url, opts)], warnings: [], kind: "sheet" };
  const gh = parseGithubUrl(url);
  if (gh) {
    const r = await fetchGithub(gh);
    return { ...r, kind: "github" };
  }
  return { docs: [await fetchWebPage(url, opts)], warnings: [], kind: "web" };
}
