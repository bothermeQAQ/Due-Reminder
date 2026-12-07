/**
 * File / text imports. An app that asks for it (`route`: web and iOS from 1.2) gets the sync rule: what
 * code established is added at once and only exceptions go to Review (routeCandidates). Without it, as
 * the 1.0 and 1.1 apps expect, every item goes to one Review batch. Uploaded content is untrusted: type
 * and size are checked, parsing happens in memory, and nothing is stored except the extracted
 * candidates (with short evidence snippets) and a content hash for duplicate detection.
 */
import { aiAllowed, aiAllowedForEmail } from "../intelligence/consent";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import type { User } from "../db/schema";
import { ApiError } from "../errors";
import { blocksFromPlainText, documentHash, extractDeadlines, type TextBlock } from "../core/extract";
import { POST_PLATFORMS, type FileKind, type TextKind, type PostPlatform } from "@/lib/import-kinds";
import { parseScheduleTable } from "../adapters/schedule-table";
import { findCourseCodes, normalizeTitle } from "../core/normalize";
import type { Candidate, SourceType } from "../core/types";
import { parseIcs } from "../adapters/canvas-ics";
import { cleanEmailBody, extractFromEmail, parsePastedEmail, parseRawEmail } from "../adapters/email";
import { parseGradescopeHtml, parseGradescopeText } from "../adapters/gradescope";
import { htmlToBlocks } from "../adapters/html";
import { extractSyllabus, readPdf } from "../adapters/syllabus";
import { materialize } from "../intelligence/materialize";
import { reconcileSemantic } from "../intelligence/merge";
import { semanticStatus } from "../intelligence";
import { runPrivateSemantic } from "../intelligence/service";
import { createBatch, findPreviousImport, routeCandidates } from "./imports";
import { userContext } from "./context";

export const UPLOAD_LIMITS = { pdf: 15 * 1024 * 1024, other: 5 * 1024 * 1024 };
const ALLOWED_EXT = /\.(pdf|ics|ical|eml|txt|md|markdown|html?|mhtml|csv|tsv)$/i;

export type UploadKind = FileKind;

/** What an import did. `batchId` is the review, when something needs the student. */
export interface ImportOutcome {
  batchId: string | null;
  warnings: string[];
  found: number;
  added: number;
  updated: number;
  toReview: number;
}

/**
 * Routed: added at once, exceptions to a review. Otherwise every item goes to one review, which the
 * 1.0 and 1.1 apps open whatever it holds.
 */
async function settle(db: DB, userId: string, candidates: Candidate[], route: boolean, batch: Parameters<typeof createBatch>[2], warnings: string[]): Promise<ImportOutcome> {
  if (!route) {
    const batchId = await createBatch(db, userId, { ...batch, candidates });
    return { batchId, warnings, found: candidates.length, added: 0, updated: 0, toReview: candidates.length };
  }
  const { sourceType, label, ...rest } = batch;
  const r = await routeCandidates(db, userId, candidates, { sourceType, label, bulk: true, batch: rest });
  return { batchId: r.batchId, warnings, found: candidates.length, added: r.created, updated: r.updated, toReview: r.review };
}

export interface UploadInput {
  kind: UploadKind;
  /** Add what code established and send only exceptions to Review (apps from 1.2). */
  route?: boolean;
  fileName: string;
  bytes: Buffer;
  mime?: string;
  courseCode?: string | null;
  courseName?: string | null;
  referenceDate?: string | null;
  termId?: string | null;
}

function detectKind(name: string, bytes: Buffer): Exclude<UploadKind, "auto"> {
  if (/\.(csv|tsv)$/i.test(name)) return "spreadsheet";
  const head = bytes.subarray(0, 4096).toString("utf8");
  if (head.startsWith("%PDF") || /\.pdf$/i.test(name)) return "syllabus";
  if (/BEGIN:VCALENDAR/i.test(head) || /\.(ics|ical)$/i.test(name)) return "ics";
  if (/\.eml$/i.test(name) || (/^(Received|From|Return-Path|MIME-Version|Delivered-To|Subject):/im.test(head) && /^Subject:/im.test(head))) return "email";
  if (/submissionTimeChart|gradescope/i.test(head + bytes.subarray(4096, 200_000).toString("utf8"))) return "gradescope";
  return "syllabus";
}

/**
 * Semantic reading of a student's own file or text, when the server has it and the student turned it
 * on. Email text needs its own consent on top. The sample workspace never uses it. A complete reading
 * decides what is imported, under the rule-based identity where both found an item (merge.ts); the
 * rule-based result is the fallback. Its items are routed like any other: what validation or code
 * couldn't establish goes to Review (materialize.ts, merge.ts).
 */
async function maybeSemantic(db: DB, user: User, ctx: Awaited<ReturnType<typeof userContext>>, content: string | TextBlock[], rules: Candidate[], args: { sourceType: SourceType; prefix: string; course?: Candidate["course"]; label: string; isEmail?: boolean }, warnings: string[]) {
  if (!semanticStatus().available || !aiAllowed(ctx.settings) || (args.isEmail && !aiAllowedForEmail(ctx.settings)) || user.isDemo) return rules;
  const blocks = typeof content === "string" ? blocksFromPlainText(content, undefined, { mergeWrapped: true }) : content;
  const documents = [{ id: "D1", url: null, title: args.isEmail ? "Email" : "Syllabus", blocks }];
  const hash = documentHash(Buffer.from(JSON.stringify([args.isEmail ? "email" : "syllabus", blocks])));
  try {
    const extraction = await runPrivateSemantic(db, user.id, documents, { timezone: ctx.courseTz, term: ctx.term, courseCode: args.course?.code ?? undefined, reference: DateTime.now().setZone(ctx.courseTz).toISODate()! }, hash, { email: args.isEmail });
    if (!extraction) {
      warnings.push("AI help wasn't available for this import.");
      return rules;
    }
    const semantic = materialize(extraction.obligations, { timezone: ctx.courseTz, term: ctx.term, sourceType: args.sourceType, externalIdPrefix: args.prefix, course: args.course, sourceLabel: args.label, documents });
    return semantic.length ? reconcileSemantic(rules, semantic).candidates : rules;
  } catch (e) {
    console.error("semantic extraction failed", e instanceof Error ? e.name : "UnknownError");
    warnings.push("AI help wasn't available for this import.");
    return rules;
  }
}

/** Not routed, as the 1.0 and 1.1 apps call it: always a review. */
export async function importUpload(db: DB, user: User, input: UploadInput & { route?: false }): Promise<ImportOutcome & { batchId: string; duplicateOf: string | null }>;
export async function importUpload(db: DB, user: User, input: UploadInput): Promise<ImportOutcome & { duplicateOf: string | null }>;
export async function importUpload(db: DB, user: User, input: UploadInput): Promise<ImportOutcome & { duplicateOf: string | null }> {
  if (!ALLOWED_EXT.test(input.fileName)) throw new ApiError(415, "Unsupported file type. Choose a PDF, calendar, email, text, saved HTML, CSV or TSV file.");
  const isPdf = /\.pdf$/i.test(input.fileName) || input.bytes.subarray(0, 4).toString() === "%PDF";
  if (input.bytes.length > (isPdf ? UPLOAD_LIMITS.pdf : UPLOAD_LIMITS.other)) throw new ApiError(413, `File too large (max ${isPdf ? 15 : 5} MB).`);
  if (input.bytes.length === 0) throw new ApiError(400, "The file is empty.");
  const ctx = await userContext(db, user, input.termId);
  const kind = input.kind === "auto" ? detectKind(input.fileName, input.bytes) : input.kind;
  const hash = documentHash(input.bytes);
  const prev = await findPreviousImport(db, user.id, hash);
  const warnings: string[] = [];
  if (prev && !input.route) warnings.push(`You already imported this exact file on ${prev.createdAt.toISOString().slice(0, 10)}. Items that are unchanged are marked as duplicates.`);
  const reference = input.referenceDate ? DateTime.fromISO(input.referenceDate, { zone: ctx.courseTz }) : ctx.term ? DateTime.fromISO(ctx.term.startDate, { zone: ctx.courseTz }) : DateTime.now().setZone(ctx.courseTz);
  const override = input.courseCode || input.courseName ? { code: input.courseCode ?? null, name: input.courseName ?? null } : null;
  let candidates: Candidate[] = [];
  let sourceType: SourceType = "syllabus_pdf";
  let label = input.fileName;
  const meta: Record<string, unknown> = { kind, size: input.bytes.length };

  if (kind === "spreadsheet") {
    sourceType = "schedule_table";
    label = `Schedule: ${input.fileName}`;
    if (!reference.isValid) throw new ApiError(400, "Choose a valid reference date.");
    const table = parseScheduleTable(input.bytes.toString("utf8"), { reference, timezone: ctx.courseTz, term: ctx.term }, label, input.courseCode ?? input.courseName);
    candidates = table.candidates;
    warnings.push(...table.warnings);
  } else if (kind === "syllabus") {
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
    const r = extractSyllabus(blocks, { reference, timezone: ctx.courseTz, term: ctx.term, sourceType: sourceType as "syllabus_pdf" | "syllabus_text", fileLabel: input.fileName, courseOverride: override });
    warnings.push(...r.warnings);
    meta.detected = r.meta;
    candidates = await maybeSemantic(db, user, ctx, blocks, r.candidates, { sourceType, prefix: `syllabus:${(r.meta.courseCode ?? input.fileName).toLowerCase()}`, course: r.candidates[0]?.course, label: `Syllabus: ${input.fileName}` }, warnings);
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
    const r = extractFromEmail(e, { sourceType: "email_file", messageKey: key, timezone: ctx.courseTz, term: ctx.term });
    warnings.push(...r.warnings);
    candidates = await maybeSemantic(db, user, ctx, `${e.subject}\n${cleanEmailBody(e.text, e.html, ctx.tz).latest}`, r.candidates, { sourceType: "email_file", prefix: key, label: `Email: ${e.subject}`, isEmail: true }, warnings);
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
  if (candidates.length === 0 && !input.route) warnings.push("No deadlines were found in this file.");
  const out = await settle(db, user.id, candidates, !!input.route, { sourceType, label, fileName: input.fileName, contentHash: hash, referenceDate: reference.toJSDate(), termId: ctx.termId, meta: { ...meta, warnings, duplicateOf: prev?.id ?? null }, candidates: [] }, warnings);
  return { ...out, duplicateOf: prev?.id ?? null };
}

export interface TextImportInput {
  kind: TextKind;
  /** As UploadInput.route. */
  route?: boolean;
  platform?: PostPlatform;
  text: string;
  courseCode?: string | null;
  courseName?: string | null;
  referenceDate?: string | null;
  termId?: string | null;
}

/** Not routed, as the 1.0 and 1.1 apps call it: always a review. */
export async function importText(db: DB, user: User, input: TextImportInput & { route?: false }): Promise<ImportOutcome & { batchId: string }>;
export async function importText(db: DB, user: User, input: TextImportInput): Promise<ImportOutcome>;
export async function importText(db: DB, user: User, input: TextImportInput): Promise<ImportOutcome> {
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
  let batchReference = new Date();
  if (input.kind === "class_post") {
    const reference = DateTime.fromISO(input.referenceDate ?? "", { zone: ctx.courseTz });
    if (!reference.isValid) throw new ApiError(400, "Choose the day the announcement was posted.");
    const platform = input.platform ?? "Other class forum";
    if (!POST_PLATFORMS.includes(platform)) throw new ApiError(400, "Choose a class forum.");
    sourceType = "class_post";
    label = platform === "Other class forum" ? "Class announcement" : `${platform} announcement`;
    const code = input.courseCode?.trim() || findCourseCodes(input.text)[0];
    const scope = documentHash(JSON.stringify([platform, code, input.courseName, reference.toISODate(), hash]));
    const result = extractDeadlines(blocksFromPlainText(input.text, undefined, { mergeWrapped: true }), {
      reference, timezone: ctx.courseTz, term: ctx.term, sourceType, mode: "message",
      course: { code, name: input.courseName }, externalIdPrefix: `post:${scope}`, sourceLabel: label,
      evidenceAt: reference.toUTC().toISO(), evidenceLocationBase: { platform, postedOn: reference.toISODate() },
    });
    batchReference = reference.toJSDate();
    candidates = result.candidates;
    warnings.push(...result.warnings);
    meta.platform = platform;
  } else if (input.kind === "spreadsheet") {
    sourceType = "schedule_table";
    label = "Pasted schedule";
    const reference = DateTime.fromISO(input.referenceDate || ctx.term?.startDate || DateTime.now().setZone(ctx.courseTz).toISODate()!, { zone: ctx.courseTz });
    if (!reference.isValid) throw new ApiError(400, "Choose a valid reference date.");
    const table = parseScheduleTable(input.text, { reference, timezone: ctx.courseTz, term: ctx.term }, label, input.courseCode ?? input.courseName);
    candidates = table.candidates;
    warnings.push(...table.warnings);
    batchReference = reference.toJSDate();
  } else if (input.kind === "email") {
    const e = parsePastedEmail(input.text, input.referenceDate ? new Date(input.referenceDate) : new Date());
    const r = extractFromEmail(e, { sourceType: "email_text", messageKey: `text:${hash.slice(0, 16)}`, timezone: ctx.courseTz, term: ctx.term });
    warnings.push(...r.warnings);
    candidates = await maybeSemantic(db, user, ctx, `${e.subject}\n${cleanEmailBody(e.text, e.html, ctx.tz).latest}`, r.candidates, { sourceType: "email_text", prefix: `text:${hash.slice(0, 16)}`, label: "Pasted email", isEmail: true }, warnings);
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
    const reference = input.referenceDate ? DateTime.fromISO(input.referenceDate, { zone: ctx.courseTz }) : ctx.term ? DateTime.fromISO(ctx.term.startDate, { zone: ctx.courseTz }) : DateTime.now().setZone(ctx.courseTz);
    const blocks = blocksFromPlainText(input.text, undefined, { mergeWrapped: true });
    const r = extractSyllabus(blocks, { reference, timezone: ctx.courseTz, term: ctx.term, sourceType: "syllabus_text", fileLabel: "pasted text", courseOverride: override });
    warnings.push(...r.warnings);
    candidates = await maybeSemantic(db, user, ctx, input.text, r.candidates, { sourceType: "syllabus_text", prefix: `syllabus:${(r.meta.courseCode ?? "pasted").toLowerCase()}`, course: r.candidates[0]?.course, label: "Pasted syllabus" }, warnings);
    sourceType = "syllabus_text";
    label = `Syllabus text${r.meta.courseCode ? `: ${r.meta.courseCode}` : ""}`;
    meta.detected = r.meta;
  }
  if (candidates.length === 0 && !input.route) warnings.push("No deadlines were found in this text.");
  return settle(db, user.id, candidates, !!input.route, { sourceType, label, contentHash: hash, referenceDate: batchReference, termId: ctx.termId, meta: { ...meta, warnings }, candidates: [] }, warnings);
}
