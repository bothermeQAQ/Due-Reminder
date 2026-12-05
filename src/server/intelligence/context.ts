/**
 * Turns parsed course documents into the input of a semantic extraction, without losing structure
 * or content.
 *
 * - Documents keep their headings, lists, table rows (with the header repeated in every chunk that
 *   holds part of the table), pages and links. Nothing is truncated: a source too large for the
 *   configured budget is not extracted at all (it falls back to the rules), never cut short.
 * - Chunks break between sections, never inside a table row or list item. Every chunk carries the
 *   course context that applies everywhere: course and term, class meeting times, course-wide due
 *   time rules, and the heading path of each section it holds.
 * - Source text is untrusted. It is fenced with a random boundary that the source can't contain,
 *   and the instructions tell the model to treat everything inside as data.
 */
import { randomBytes } from "node:crypto";
import type { TextBlock } from "../core/extract";
import type { TermInfo } from "../core/types";
import { findMeetings, findPolicies } from "../core/series";

export interface SourceDocument {
  /** Short id used in evidence ("D1"). */
  id: string;
  url: string | null;
  title: string | null;
  /** File path in a repository, or file name. */
  path?: string | null;
  blocks: TextBlock[];
  /** When the document was last modified, if known. Newer statements win conflicts. */
  lastModified?: string | null;
  /** How authoritative the document is for deadlines (higher wins a conflict). */
  authority?: number;
}

export interface CourseContext {
  courseCode?: string | null;
  courseName?: string | null;
  term?: TermInfo | null;
  timezone: string;
  /** "Today", for relative phrases in announcements. */
  reference: string;
}

export interface Section {
  document: string;
  /** Heading path: "Syllabus › Weekly Quizzes". */
  path: string;
  lines: string[];
  /** Table header of the rows in this section, repeated when the section is split. */
  tableHeader?: string[];
  chars: number;
}

export interface Chunk {
  index: number;
  /** Text given to the model. */
  input: string;
  documents: string[];
  chars: number;
}

/** Text form used to check quotes: case, spacing, dashes, quotes and Markdown marks don't matter. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[*_#>|~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whole text of a document as the model sees it, normalised for quote checks. */
export function documentText(doc: SourceDocument): string {
  // The lines a chunk shows the model, table headers included: a quote from a header is in the source.
  const lines: string[] = [];
  let header = "";
  for (const b of doc.blocks) {
    if (b.kind === "table_row" && b.header?.length) {
      const head = `| ${b.header.join(" | ")} |`;
      if (head !== header) lines.push((header = head));
    }
    lines.push(blockLine(b));
  }
  return normalizeForMatch(lines.join("\n"));
}

/** Whether `quote` appears in `doc`. Tolerates the ellipsis a model may use to skip words. */
export function quoteInDocument(quote: string, docText: string): boolean {
  const q = normalizeForMatch(quote).replace(/^["']|["']$/g, "");
  if (q.length < 3) return false;
  if (docText.includes(q)) return true;
  const parts = q.split(/\s*(?:\.\.\.|…)\s*/).filter((p) => p.length >= 3);
  if (parts.length < 2) return false;
  let from = 0;
  for (const p of parts) {
    const at = docText.indexOf(p, from);
    if (at < 0) return false;
    from = at + p.length;
  }
  return true;
}

function blockLine(b: TextBlock): string {
  const page = b.page ? ` [p.${b.page}]` : "";
  if (b.kind === "heading") return `${"#".repeat(Math.min(b.level ?? 2, 6))} ${b.text}${page}`;
  if (b.kind === "list_item") return `- ${b.text}${page}`;
  if (b.kind === "table_row" && b.cells) return `| ${b.cells.map((c) => c.replace(/\|/g, "/")).join(" | ")} |${page}`;
  return `${b.text}${page}`;
}

/** Sections of a document, split at headings, with their heading path. */
export function sectionsOf(doc: SourceDocument): Section[] {
  const sections: Section[] = [];
  const path: Array<{ level: number; text: string }> = [];
  let current: Section | null = null;
  let lastHeader: string[] | undefined;
  const title = doc.title ?? doc.path ?? doc.url ?? doc.id;
  const open = () => {
    current = { document: doc.id, path: [title, ...path.map((p) => p.text)].join(" › "), lines: [], chars: 0 };
    sections.push(current);
    lastHeader = undefined;
    return current;
  };
  for (const b of doc.blocks) {
    if (!b.text.trim()) continue;
    if (b.kind === "heading") {
      const level = b.level ?? 2;
      while (path.length && path[path.length - 1].level >= level) path.pop();
      path.push({ level, text: b.text.trim().slice(0, 80) });
      open();
    }
    const s: Section = current ?? open();
    if (b.kind === "table_row" && b.header?.length && b.header !== lastHeader) {
      s.tableHeader = b.header;
      const head = `| ${b.header.join(" | ")} |`;
      s.lines.push(head);
      s.chars += head.length + 1;
      lastHeader = b.header;
    }
    const line = blockLine(b);
    s.lines.push(line);
    s.chars += line.length + 1;
  }
  return sections;
}

/** Facts that apply to the whole course: meeting times and course-wide due time rules. */
export function globalContext(docs: SourceDocument[], ctx: CourseContext): string[] {
  const lines: string[] = [];
  if (ctx.courseCode || ctx.courseName) lines.push(`Course: ${[ctx.courseCode, ctx.courseName].filter(Boolean).join(" — ")}`);
  if (ctx.term) {
    const t = ctx.term;
    lines.push(`Term: ${t.name}, ${t.startDate} to ${t.endDate}${t.week1Start ? `; Week 1 starts Monday ${t.week1Start}` : ""}${t.finalsStart ? `; finals ${t.finalsStart} to ${t.finalsEnd ?? t.endDate}` : ""}`);
    if (t.holidays?.length) lines.push(`Holidays (no classes): ${t.holidays.map((h) => `${h.date} ${h.name}`).join("; ")}`);
  }
  lines.push(`Time zone: ${ctx.timezone}`);
  lines.push(`Today: ${ctx.reference}`);
  for (const d of docs) {
    for (const m of findMeetings(d.blocks)) lines.push(`Meeting (${d.id}): ${m.evidence}`);
    for (const p of findPolicies(d.blocks)) lines.push(`Due time rule (${d.id}): ${p.evidence}`);
  }
  return [...new Set(lines)];
}

export interface ChunkOptions {
  /** Most characters of source text per chunk. */
  maxChunkChars: number;
  /** Most characters of source text per extraction, across chunks. */
  maxTotalChars: number;
}

export class SourceTooLargeError extends Error {
  constructor(readonly chars: number, readonly limit: number) {
    super(`The source has ${chars} characters, more than the ${limit} allowed for one extraction.`);
  }
}

/** A boundary marker that does not occur in the source. */
export function boundaryFor(text: string): string {
  for (;;) {
    const b = `SOURCE-${randomBytes(6).toString("hex").toUpperCase()}`;
    if (!text.includes(b)) return b;
  }
}

/**
 * Splits documents into chunks along section boundaries. A section longer than one chunk is split
 * between lines, and a table header is repeated in each part. Throws SourceTooLargeError instead of
 * dropping content.
 */
export function buildChunks(docs: SourceDocument[], ctx: CourseContext, opts: ChunkOptions): { chunks: Chunk[]; boundary: string; totalChars: number } {
  const sections = docs.flatMap(sectionsOf);
  const totalChars = sections.reduce((n, s) => n + s.chars, 0);
  if (totalChars > opts.maxTotalChars) throw new SourceTooLargeError(totalChars, opts.maxTotalChars);
  const header = globalContext(docs, ctx);
  const raw = sections.map((s) => s.lines.join("\n")).join("\n");
  const boundary = boundaryFor(raw + header.join("\n"));
  const docMeta = new Map(docs.map((d) => [d.id, d]));

  // Pieces no larger than a chunk, each tagged with its section.
  const pieces: Array<{ section: Section; lines: string[]; chars: number }> = [];
  for (const s of sections) {
    if (s.chars <= opts.maxChunkChars) {
      pieces.push({ section: s, lines: s.lines, chars: s.chars });
      continue;
    }
    let part: string[] = [];
    let size = 0;
    const head = s.tableHeader ? `| ${s.tableHeader.join(" | ")} |` : null;
    for (const line of s.lines) {
      if (size + line.length + 1 > opts.maxChunkChars && part.length) {
        pieces.push({ section: s, lines: part, chars: size });
        part = head && line.startsWith("|") && line !== head ? [head] : [];
        size = part.reduce((n, l) => n + l.length + 1, 0);
      }
      part.push(line);
      size += line.length + 1;
    }
    if (part.length) pieces.push({ section: s, lines: part, chars: size });
  }

  const chunks: Chunk[] = [];
  let group: typeof pieces = [];
  let size = 0;
  const flush = () => {
    if (!group.length) return;
    const documents = [...new Set(group.map((p) => p.section.document))];
    const body: string[] = [];
    let lastDoc = "";
    for (const p of group) {
      if (p.section.document !== lastDoc) {
        const d = docMeta.get(p.section.document)!;
        body.push(`=== Document ${d.id}${d.title ? `: ${d.title}` : ""}${d.url ? ` (${d.url})` : ""}${d.lastModified ? ` · last modified ${d.lastModified.slice(0, 10)}` : ""}`);
        lastDoc = p.section.document;
      }
      body.push(`--- Section: ${p.section.path}`);
      body.push(...p.lines);
    }
    const input = [`<<${boundary}:CONTEXT>>`, ...header, `<<${boundary}:END-CONTEXT>>`, `<<${boundary}:SOURCE>>`, ...body, `<<${boundary}:END-SOURCE>>`].join("\n");
    // Links, addresses and bearer credentials have no role in date extraction. Keep evidence
    // validation and links on the server using the original source documents.
    const minimized = input
      .replace(/(?:https?|webcal):\/\/[^\s<>"|]+/gi, "[link]")
      .replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
      .replace(/\b(?:Bearer\s+[^\s]+|AIza[\w-]{25,}|gh[pousr]_[\w]+|github_pat_[\w]+)/gi, "[credential]");
    chunks.push({ index: chunks.length, input: minimized, documents, chars: size });
    group = [];
    size = 0;
  };
  for (const p of pieces) {
    if (size + p.chars > opts.maxChunkChars) flush();
    group.push(p);
    size += p.chars;
  }
  flush();
  return { chunks, boundary, totalChars };
}

/** Rough token estimate for budgets (about four characters per token). Providers report real usage. */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}
