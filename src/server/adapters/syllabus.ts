/**
 * Syllabus reader: PDF (text layer + layout-aware table reconstruction), scanned PDFs via OCR
 * (system tesseract), and pasted text. Every extracted line keeps its page number as evidence.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { blocksFromPlainText, extractDeadlines, type TextBlock } from "../core/extract";
import { findCourseCodes } from "../core/normalize";
import { detectTermName } from "../core/terms";
import type { Candidate, SourceType } from "../core/types";
import type { DateContext } from "../core/dates";

const pExecFile = promisify(execFile);

export interface PdfReadResult {
  blocks: TextBlock[];
  pages: number;
  textPages: number;
  ocrPages: number[];
  unreadablePages: number[];
  warnings: string[];
  fullText: string;
}

interface Item {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

interface Line {
  y: number;
  fontSize: number;
  cells: Array<{ text: string; x: number; end: number }>;
}

function buildLines(items: Item[]): Line[] {
  const sorted = items.filter((i) => i.str.trim() !== "").sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Array<{ y: number; fontSize: number; items: Item[] }> = [];
  for (const it of sorted) {
    const tol = Math.max(2, it.fontSize * 0.45);
    const line = lines.find((l) => Math.abs(l.y - it.y) <= tol);
    if (line) line.items.push(it);
    else lines.push({ y: it.y, fontSize: it.fontSize, items: [it] });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((l) => {
      const its = l.items.sort((a, b) => a.x - b.x);
      const cells: Line["cells"] = [];
      for (const it of its) {
        const last = cells[cells.length - 1];
        const gap = last ? it.x - last.end : 0;
        const fs = Math.max(6, it.fontSize || l.fontSize || 10);
        if (!last || gap > Math.max(14, fs * 1.8)) cells.push({ text: it.str.trim(), x: it.x, end: it.x + it.width });
        else {
          last.text += (gap > fs * 0.12 && !last.text.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str.trim();
          last.end = it.x + it.width;
        }
      }
      return { y: l.y, fontSize: Math.max(...its.map((i) => i.fontSize || 0)), cells: cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, " ").trim() })) };
    });
}

const HEADER_CELL = /^(week|wk|date|day|dates?|topics?|lecture|lectures|due|deliverables?|assignments?|homework|readings?|exams?|assessments?|notes|what'?s due|in class|session)\b/i;

function linesToBlocks(lines: Line[], page: number, medianFont: number): TextBlock[] {
  const blocks: TextBlock[] = [];
  let header: { cells: string[]; xs: number[] } | null = null;
  let para: { text: string; y: number; fontSize: number } | null = null;
  const flushPara = () => {
    if (para) blocks.push({ text: para.text, kind: "paragraph", page });
    para = null;
  };
  for (const line of lines) {
    const texts = line.cells.map((c) => c.text);
    const joined = texts.join(" ");
    if (line.cells.length >= 2 && texts.filter((t) => HEADER_CELL.test(t)).length >= 2) {
      flushPara();
      header = { cells: texts, xs: line.cells.map((c) => c.x) };
      continue;
    }
    if (line.cells.length >= 2 && header) {
      flushPara();
      // Align cells to header columns by x position (handles empty cells).
      const row: string[] = header.cells.map(() => "");
      for (const c of line.cells) {
        let best = 0;
        for (let i = 0; i < header.xs.length; i++) if (header.xs[i] <= c.x + 12) best = i;
        row[best] = row[best] ? `${row[best]} ${c.text}` : c.text;
      }
      blocks.push({ text: row.filter(Boolean).join(" | "), kind: "table_row", cells: row, header: header.cells, page });
      continue;
    }
    if (line.cells.length >= 2) {
      flushPara();
      blocks.push({ text: texts.join(" | "), kind: "table_row", cells: texts, header: [], page });
      continue;
    }
    // Single-cell line: heading, bullet, or paragraph continuation.
    const isHeading = (line.fontSize > medianFont * 1.18 && joined.length < 90) || (/^[A-Z0-9 &:/()-]{4,60}$/.test(joined) && !/\d{1,2}:\d{2}/.test(joined));
    const isBullet = /^([•●▪◦\-*–]|\d{1,2}[.)])\s+/.test(joined);
    if (isHeading) {
      flushPara();
      header = null;
      blocks.push({ text: joined, kind: "heading", level: line.fontSize > medianFont * 1.5 ? 1 : 2, page });
      continue;
    }
    if (isBullet) {
      flushPara();
      para = { text: joined.replace(/^([•●▪◦\-*–]|\d{1,2}[.)])\s+/, ""), y: line.y, fontSize: line.fontSize };
      continue;
    }
    const startsExamListing = /^(?:midterm(?:\s+\d+)?(?:\s+exam)?|final\s+exam)(?:\s+review)?\s*:/i.test(joined);
    const startsScheduleLine = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(joined);
    if (!startsScheduleLine && !startsExamListing && para && para.y - line.y < Math.max(line.fontSize, para.fontSize) * 1.9 && !/[.!?]$/.test(para.text)) {
      para.text += ` ${joined}`;
      para.y = line.y;
    } else {
      flushPara();
      para = { text: joined, y: line.y, fontSize: line.fontSize };
    }
  }
  flushPara();
  return blocks;
}

let tesseractChecked: string | null | undefined;
export async function findTesseract(): Promise<string | null> {
  if (tesseractChecked !== undefined) return tesseractChecked;
  const candidates = [process.env.TESSERACT_PATH, "tesseract", "/opt/homebrew/bin/tesseract", "/usr/bin/tesseract", "/usr/local/bin/tesseract"].filter(Boolean) as string[];
  for (const c of candidates) {
    try {
      await pExecFile(c, ["--version"], { timeout: 5000 });
      tesseractChecked = c;
      return c;
    } catch {
      /* try next */
    }
  }
  tesseractChecked = null;
  return null;
}

async function ocrPng(png: Uint8Array): Promise<string> {
  const bin = await findTesseract();
  if (!bin) throw new Error("tesseract not installed");
  const dir = await mkdtemp(path.join(tmpdir(), "due-ocr-"));
  try {
    const file = path.join(dir, "page.png");
    await writeFile(file, png);
    const { stdout } = await pExecFile(bin, [file, "stdout", "-l", "eng", "--psm", "4"], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function readPdf(data: Uint8Array, opts: { maxPages?: number; maxOcrPages?: number } = {}): Promise<PdfReadResult> {
  const { getDocumentProxy, extractTextItems, inspectPages, renderPageAsImage } = await import("unpdf");
  const warnings: string[] = [];
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(data));
  } catch (e) {
    const msg = (e as Error).message ?? "";
    throw new Error(/password/i.test(msg) ? "This PDF is password-protected." : `Could not open PDF: ${msg}`);
  }
  const total = doc.numPages;
  const maxPages = Math.min(total, opts.maxPages ?? 40);
  if (total > maxPages) warnings.push(`Only the first ${maxPages} of ${total} pages were read.`);
  const { items } = await extractTextItems(doc);
  const inspection = await inspectPages(doc).catch(() => null);
  const blocks: TextBlock[] = [];
  const ocrPages: number[] = [];
  const unreadable: number[] = [];
  let textPages = 0;
  let ocrBudget = opts.maxOcrPages ?? 10;
  for (let p = 0; p < maxPages; p++) {
    const pageItems = (items[p] ?? []) as Item[];
    const textLen = pageItems.reduce((n, i) => n + i.str.replace(/\s/g, "").length, 0);
    const insp = inspection?.pages[p];
    const scanned = textLen < 25 || (insp ? insp.invisibleTextLength > textLen * 0.8 && insp.imageCoverage > 0.5 : false);
    if (!scanned) {
      textPages++;
      const fonts = pageItems.map((i) => i.fontSize).filter((f) => f > 0).sort((a, b) => a - b);
      const median = fonts[Math.floor(fonts.length / 2)] ?? 10;
      blocks.push(...linesToBlocks(buildLines(pageItems), p + 1, median));
      continue;
    }
    if (ocrBudget <= 0) {
      unreadable.push(p + 1);
      continue;
    }
    ocrBudget--;
    try {
      const png = await renderPageAsImage(doc, p + 1, { canvasImport: () => import("@napi-rs/canvas"), scale: 2.5 });
      const text = await ocrPng(png as Uint8Array);
      if (text.replace(/\s/g, "").length < 15) unreadable.push(p + 1);
      else {
        ocrPages.push(p + 1);
        blocks.push(...blocksFromPlainText(text, p + 1, { mergeWrapped: true }));
      }
    } catch (e) {
      unreadable.push(p + 1);
      if (/tesseract/.test((e as Error).message)) warnings.push("Scanned pages found but OCR (tesseract) is not installed on the server.");
    }
  }
  if (ocrPages.length) warnings.push(`Page${ocrPages.length > 1 ? "s" : ""} ${ocrPages.join(", ")} were scanned images and were read with OCR — double-check dates.`);
  if (unreadable.length) warnings.push(`Page${unreadable.length > 1 ? "s" : ""} ${unreadable.join(", ")} could not be read (scanned image without recognisable text).`);
  await (doc as unknown as { cleanup?: () => Promise<void> }).cleanup?.();
  return { blocks, pages: total, textPages, ocrPages, unreadablePages: [...new Set(unreadable)], warnings: [...new Set(warnings)], fullText: blocks.map((b) => b.text).join("\n") };
}

export interface SyllabusMeta {
  courseCode: string | null;
  courseName: string | null;
  termName: string | null;
}

export function detectSyllabusMeta(blocks: TextBlock[]): SyllabusMeta {
  const head = blocks.slice(0, 40).map((b) => b.text);
  const text = head.join("\n");
  const counts = new Map<string, number>();
  for (const b of blocks.slice(0, 200)) for (const c of findCourseCodes(b.text)) counts.set(c, (counts.get(c) ?? 0) + 1);
  // Prefer codes on the first lines, then frequency.
  const firstCode = findCourseCodes(head.slice(0, 6).join(" "))[0];
  const courseCode = firstCode ?? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  let courseName: string | null = null;
  if (courseCode) {
    const line = head.find((l) => findCourseCodes(l).includes(courseCode));
    if (line) {
      const after = line.split(/[:–—-]\s+/).slice(1).join(" - ").trim();
      courseName =
        after && after.length < 80
          ? after
              .replace(/\s*[-–—|,]\s*[^-–—|,]*\b(term|quarter|semester|fall|winter|spring|summer)\b.*$/i, "")
              .replace(/\s*\(?(Fall|Winter|Spring|Summer)\s+20\d{2}\)?\s*$/i, "")
              .replace(/\s+/g, " ")
              .trim() || null
          : null;
    }
  }
  return { courseCode, courseName, termName: detectTermName(text) };
}

export interface SyllabusExtractOptions extends DateContext {
  sourceType: Extract<SourceType, "syllabus_pdf" | "syllabus_text">;
  fileLabel: string;
  courseOverride?: { code?: string | null; name?: string | null } | null;
}

export function extractSyllabus(blocks: TextBlock[], opts: SyllabusExtractOptions): { candidates: Candidate[]; meta: SyllabusMeta; warnings: string[] } {
  const meta = detectSyllabusMeta(blocks);
  const code = opts.courseOverride?.code ?? meta.courseCode;
  const name = opts.courseOverride?.name ?? meta.courseName;
  const warnings: string[] = [];
  if (!code) warnings.push("Course code not detected — set the course before importing.");
  const r = extractDeadlines(blocks, {
    reference: opts.reference,
    timezone: opts.timezone,
    term: opts.term,
    sourceType: opts.sourceType,
    // Stable per course (not per file) so a revised syllabus updates the same items.
    externalIdPrefix: `syllabus:${(code ?? opts.fileLabel).toLowerCase().replace(/\s+/g, "")}`,
    course: code || name ? { code: code ?? undefined, name: name ?? undefined } : undefined,
    sourceLabel: `Syllabus: ${opts.fileLabel}`,
    evidenceAt: opts.reference.toUTC().toISO(),
    mode: "document",
  });
  if (!opts.term) warnings.push("No academic term selected — “Week N”, “finals week” and recurring deadlines can't be turned into dates.");
  return { candidates: r.candidates, meta, warnings: [...warnings, ...r.warnings] };
}
