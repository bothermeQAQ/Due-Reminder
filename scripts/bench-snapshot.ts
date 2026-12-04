/**
 * Saves a public course source as a benchmark snapshot: `npm run bench:snapshot -- <case-id> <url>`.
 * Stores the parsed documents (headings, lists, tables, pages) exactly as the sync reads them, so
 * the benchmark replays the same input offline. Public sources only.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fetchSource, type FetchedSource } from "../src/server/adapters/web";
import { readPdf } from "../src/server/adapters/syllabus";
import { safeFetch } from "../src/server/security/safe-fetch";

const [id, url] = process.argv.slice(2);
if (!id || !url) {
  console.error("Usage: npm run bench:snapshot -- <case-id> <url>");
  process.exit(1);
}

/** A PDF syllabus is read the way an uploaded file is. */
async function fetchPdf(u: string): Promise<Omit<FetchedSource, "kind"> & { kind: "pdf" }> {
  const res = await safeFetch(u, { maxBytes: 15 * 1024 * 1024, allowedContentTypes: /^application\/(pdf|octet-stream)$/ });
  const pdf = await readPdf(new Uint8Array(res.body));
  const title = decodeURIComponent(new URL(res.url).pathname.split("/").pop() ?? "syllabus.pdf");
  return { kind: "pdf", warnings: pdf.warnings, docs: [{ url: res.url, viewUrl: res.url, title, blocks: pdf.blocks, contentHash: createHash("sha256").update(res.body).digest("hex"), lastModified: res.headers["last-modified"] ?? null }] };
}

const src = /\.pdf($|\?)/i.test(url) ? await fetchPdf(url) : await fetchSource(url);
const dir = path.join("bench", "cases", id);
mkdirSync(dir, { recursive: true });
const snapshot = {
  url,
  kind: src.kind,
  repoName: src.repoName ?? null,
  fetchedAt: new Date().toISOString(),
  warnings: src.warnings,
  docs: src.docs.map((d) => ({ url: d.url, viewUrl: d.viewUrl, path: d.path ?? null, title: d.title, lastModified: d.lastModified, contentHash: d.contentHash, blocks: d.blocks, ...(d.table !== undefined ? { table: d.table } : {}) })),
};
writeFileSync(path.join(dir, "source.json"), JSON.stringify(snapshot, null, 1) + "\n");
console.log(`${id}: ${src.docs.length} documents, ${src.docs.reduce((n, d) => n + d.blocks.length, 0)} blocks`);
