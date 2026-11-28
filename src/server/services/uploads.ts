/**
 * File / text imports → Import Review batches. Uploaded content is untrusted: type and size are
 * checked, parsing happens in memory, and nothing is stored except the extracted candidates
 * (with short evidence snippets) and a content hash for duplicate detection.
 */
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import type { User } from "../db/schema";
import { ApiError } from "../errors";
import { blocksFromPlainText, documentHash, type TextBlock } from "../core/extract";
import { normalizeTitle } from "../core/normalize";
import type { Candidate, SourceType } from "../core/types";
import { parseIcs } from "../adapters/canvas-ics";
import { extractFromEmail, parsePastedEmail, parseRawEmail } from "../adapters/email";
import { parseGradescopeHtml, parseGradescopeText } from "../adapters/gradescope";
import { htmlToBlocks } from "../adapters/html";
import { extractSyllabus, readPdf } from "../adapters/syllabus";
import { aiProviderStatus, extractWithAi } from "../ai/extract-ai";
import { createBatch, findPreviousImport } from "./imports";
import { userContext } from "./context";

export const UPLOAD_LIMITS = { pdf: 15 * 1024 * 1024, other: 5 * 1024 * 1024 };
const ALLOWED_EXT = /\.(pdf|ics|ical|eml|txt|md|markdown|html?|mhtml)$/i;

export type UploadKind = "auto" | "syllabus" | "ics" | "email" | "gradescope";

export interface UploadInput {
  kind: UploadKind;
  fileName: string;
  bytes: Buffer;
  mime?: string;
  courseCode?: string | null;
  courseName?: string | null;
  referenceDate?: string | null;
  termId?: string | null;
}

function detectKind(name: string, bytes: Buffer): Exclude<UploadKind, "auto"> {
  const head = bytes.subarray(0, 4096).toString("utf8");
  if (head.startsWith("%PDF") || /\.pdf$/i.test(name)) return "syllabus";
  if (/BEGIN:VCALENDAR/i.test(head) || /\.(ics|ical)$/i.test(name)) return "ics";
  if (/\.eml$/i.test(name) || (/^(Received|From|Return-Path|MIME-Version|Delivered-To|Subject):/im.test(head) && /^Subject:/im.test(head))) return "email";
  if (/submissionTimeChart|gradescope/i.test(head + bytes.subarray(4096, 200_000).toString("utf8"))) return "gradescope";
  return "syllabus";
}

async function maybeAi(user: User, ctx: Awaited<ReturnType<typeof userContext>>, text: string, rules: Candidate[], args: { sourceType: SourceType; prefix: string; course?: Candidate["course"]; label: string; isGmail?: boolean }, warnings: string[]) {
  const ai = aiProviderStatus();
  if (!ai.enabled || !ctx.settings.allowAiProcessing || (args.isGmail && !ctx.settings.allowAiForGmail) || user.isDemo) return rules;
  try {
    const r = await extractWithAi({ text, reference: DateTime.now().setZone(ctx.tz), timezone: ctx.tz, term: ctx.term, sourceType: args.sourceType, externalIdPrefix: args.prefix, course: args.course, sourceLabel: args.label });
    warnings.push(...r.warnings);
    const have = new Set(rules.map((c) => normalizeTitle(c.title)));
    return [...rules, ...r.candidates.filter((c) => !have.has(normalizeTitle(c.title)))];
  } catch (e) {
    warnings.push(`AI extraction failed (${(e as Error).message.slice(0, 120)}); rule-based results shown.`);
    return rules;
  }
}

export async function importUpload(db: DB, user: User, input: UploadInput): Promise<{ batchId: string; warnings: string[]; duplicateOf: string | null }> {
  if (!ALLOWED_EXT.test(input.fileName)) throw new ApiError(415, "Unsupported file type. Upload a PDF, .ics, .eml, .txt/.md or a saved .html page.");
  const isPdf = /\.pdf$/i.test(input.fileName) || input.bytes.subarray(0, 4).toString() === "%PDF";
  if (input.bytes.length > (isPdf ? UPLOAD_LIMITS.pdf : UPLOAD_LIMITS.other)) throw new ApiError(413, `File too large (max ${isPdf ? 15 : 5} MB).`);
  if (input.bytes.length === 0) throw new ApiError(400, "The file is empty.");
  const ctx = await userContext(db, user, input.termId);
  const kind = input.kind === "auto" ? detectKind(input.fileName, input.bytes) : input.kind;
  const hash = documentHash(input.bytes);
  const prev = await findPreviousImport(db, user.id, hash);
  const warnings: string[] = [];
  if (prev) warnings.push(`You already imported this exact file on ${prev.createdAt.toISOString().slice(0, 10)}. Items that are unchanged are marked as duplicates.`);
  const reference = input.referenceDate ? DateTime.fromISO(input.referenceDate, { zone: ctx.tz }) : ctx.term ? DateTime.fromISO(ctx.term.startDate, { zone: ctx.tz }) : DateTime.now().setZone(ctx.tz);
  const override = input.courseCode || input.courseName ? { code: input.courseCode ?? null, name: input.courseName ?? null } : null;
  let candidates: Candidate[] = [];
  let sourceType: SourceType = "syllabus_pdf";
  let label = input.fileName;
  const meta: Record<string, unknown> = { kind, size: input.bytes.length };

  if (kind === "syllabus") {
    let blocks: TextBlock[];
    if (isPdf) {
      const pdf = await readPdf(new Uint8Array(input.bytes));
      blocks = pdf.blocks;
      warnings.push(...pdf.warnings);
      Object.assign(meta, { pages: pdf.pages, textPages: pdf.textPages, ocrPages: pdf.ocrPages, unreadablePages: pdf.unreadablePages });
      sourceType = "syllabus_pdf";
      if (blocks.length === 0) throw new ApiError(422, pdf.unreadablePages.length ? "This PDF appears to be scanned and no text could be recognised. Try a clearer scan or paste the syllabus text." : "No text found in this PDF.");
    } else {
      const text = input.bytes.toString("utf8");
      blocks = /^\s*</.test(text) ? htmlToBlocks(text).blocks : blocksFromPlainText(text, undefined, { mergeWrapped: true });
      sourceType = "syllabus_text";
    }
    const r = extractSyllabus(blocks, { reference, timezone: ctx.tz, term: ctx.term, sourceType: sourceType as "syllabus_pdf" | "syllabus_text", fileLabel: input.fileName, courseOverride: override });
    warnings.push(...r.warnings);
    meta.detected = r.meta;
    candidates = await maybeAi(user, ctx, blocks.map((b) => b.text).join("\n"), r.candidates, { sourceType, prefix: `syllabus:${(r.meta.courseCode ?? input.fileName).toLowerCase()}`, course: r.candidates[0]?.course, label: `Syllabus: ${input.fileName}` }, warnings);
    label = `Syllabus: ${input.fileName}`;
  } else if (kind === "ics") {
    const r = parseIcs(input.bytes.toString("utf8"), { timezone: ctx.tz, courseTimezone: ctx.term?.timezone, sourceType: "canvas_ics", windowDays: { back: 400, ahead: 400 } });
    warnings.push(...r.warnings);
    candidates = r.candidates;
    sourceType = "canvas_ics";
    label = `Calendar file: ${input.fileName}`;
    meta.calendar = r.meta;
  } else if (kind === "email") {
    const e = await parseRawEmail(input.bytes);
    const key = `eml:${e.messageId ?? hash.slice(0, 16)}`;
    const r = extractFromEmail(e, { sourceType: "email_file", messageKey: key, timezone: ctx.tz, term: ctx.term });
    warnings.push(...r.warnings);
    candidates = await maybeAi(user, ctx, `${e.subject}\n${e.text}`, r.candidates, { sourceType: "email_file", prefix: key, label: `Email: ${e.subject}` }, warnings);
    sourceType = "email_file";
    label = `Email: ${e.subject || input.fileName}`;
    Object.assign(meta, { classification: r.classification, intent: r.intent, emailDate: e.date?.toISOString(), quotedRemoved: r.quotedRemoved, from: e.from.address });
  } else if (kind === "gradescope") {
    const r = parseGradescopeHtml(input.bytes.toString("utf8"), { timezone: ctx.tz });
    warnings.push(...r.warnings);
    candidates = override ? r.candidates.map((c) => ({ ...c, course: { ...c.course, ...override } })) : r.candidates;
    sourceType = "gradescope_import";
    label = `Gradescope page: ${(r.meta?.courseTitle as string) || input.fileName}`;
    meta.gradescope = r.meta;
  }
  if (candidates.length === 0) warnings.push("No deadlines were found in this file.");
  const batchId = await createBatch(db, user.id, { sourceType, label, fileName: input.fileName, contentHash: hash, referenceDate: reference.toJSDate(), termId: ctx.termId, meta: { ...meta, warnings, duplicateOf: prev?.id ?? null }, candidates });
  return { batchId, warnings, duplicateOf: prev?.id ?? null };
}

export interface TextImportInput {
  kind: "email" | "syllabus" | "gradescope";
  text: string;
  courseCode?: string | null;
  courseName?: string | null;
  referenceDate?: string | null;
  termId?: string | null;
}

export async function importText(db: DB, user: User, input: TextImportInput): Promise<{ batchId: string; warnings: string[] }> {
  if (input.text.length > 300_000) throw new ApiError(413, "Text too long (max 300k characters).");
  if (input.text.trim().length < 5) throw new ApiError(400, "Paste some text first.");
  const ctx = await userContext(db, user, input.termId);
  const hash = documentHash(input.text);
  const warnings: string[] = [];
  const override = input.courseCode || input.courseName ? { code: input.courseCode ?? null, name: input.courseName ?? null } : null;
  let candidates: Candidate[] = [];
  let sourceType: SourceType;
  let label: string;
  const meta: Record<string, unknown> = { kind: input.kind };
  if (input.kind === "email") {
    const e = parsePastedEmail(input.text, input.referenceDate ? new Date(input.referenceDate) : new Date());
    const r = extractFromEmail(e, { sourceType: "email_text", messageKey: `text:${hash.slice(0, 16)}`, timezone: ctx.tz, term: ctx.term });
    warnings.push(...r.warnings);
    candidates = await maybeAi(user, ctx, input.text, r.candidates, { sourceType: "email_text", prefix: `text:${hash.slice(0, 16)}`, label: "Pasted email" }, warnings);
    if (override) candidates = candidates.map((c) => ({ ...c, course: { ...c.course, ...override } }));
    sourceType = "email_text";
    label = `Pasted email${e.subject ? `: ${e.subject}` : ""}`;
    Object.assign(meta, { classification: r.classification, intent: r.intent, referenceDate: r.referenceDate.toISOString() });
    if (!e.date || (!/^Date:/im.test(input.text) && !input.referenceDate)) warnings.push("No Date: header found — relative dates were resolved against today. Add the email's date for accuracy.");
  } else if (input.kind === "gradescope") {
    const r = parseGradescopeText(input.text, { timezone: ctx.tz, courseName: input.courseName ?? input.courseCode ?? undefined, term: ctx.term });
    warnings.push(...r.warnings);
    candidates = r.candidates;
    sourceType = "gradescope_import";
    label = `Gradescope (pasted): ${input.courseName ?? input.courseCode ?? "course"}`;
  } else {
    const reference = input.referenceDate ? DateTime.fromISO(input.referenceDate, { zone: ctx.tz }) : ctx.term ? DateTime.fromISO(ctx.term.startDate, { zone: ctx.tz }) : DateTime.now().setZone(ctx.tz);
    const blocks = blocksFromPlainText(input.text, undefined, { mergeWrapped: true });
    const r = extractSyllabus(blocks, { reference, timezone: ctx.tz, term: ctx.term, sourceType: "syllabus_text", fileLabel: "pasted text", courseOverride: override });
    warnings.push(...r.warnings);
    candidates = await maybeAi(user, ctx, input.text, r.candidates, { sourceType: "syllabus_text", prefix: `syllabus:${(r.meta.courseCode ?? "pasted").toLowerCase()}`, course: r.candidates[0]?.course, label: "Pasted syllabus" }, warnings);
    sourceType = "syllabus_text";
    label = `Syllabus text${r.meta.courseCode ? `: ${r.meta.courseCode}` : ""}`;
    meta.detected = r.meta;
  }
  if (candidates.length === 0) warnings.push("No deadlines were found in this text.");
  const batchId = await createBatch(db, user.id, { sourceType, label, contentHash: hash, referenceDate: new Date(), termId: ctx.termId, meta: { ...meta, warnings }, candidates });
  return { batchId, warnings };
}
