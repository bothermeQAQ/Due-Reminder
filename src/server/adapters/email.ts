/**
 * Email understanding — shared by Gmail sync, .eml upload and pasted email text.
 *
 *  1. MIME parsing (mailparser): headers, text/HTML parts, attachments.
 *  2. Body cleaning: drop quoted replies ("On … wrote:", blockquotes, ">" lines, Outlook headers),
 *     unwrap forwarded messages (their own Date becomes the reference date), drop signatures.
 *  3. Classification: Canvas notification templates (verified in canvas-lms app/messages),
 *     Gradescope notifications (heuristic), Campuswire, instructor/other.
 *  4. Deadline extraction in "message" mode, relative to the email's Date — never the send date
 *     itself as a deadline.
 */
import { simpleParser, type ParsedMail } from "mailparser";
import { DateTime } from "luxon";
import { blocksFromPlainText, detectIntent, extractDeadlines } from "../core/extract";
import { findDates, toIso } from "../core/dates";
import { cleanTitle, findCourseCodes, inferType } from "../core/normalize";
import type { Candidate, Intent, SourceType, TermInfo } from "../core/types";
import { parseIcs } from "./canvas-ics";
import { htmlToBlocks } from "./html";
import * as cheerio from "cheerio";

export interface ParsedEmail {
  subject: string;
  from: { address: string; name: string };
  date: Date | null;
  messageId: string | null;
  text: string;
  html: string | null;
  attachments: Array<{ filename: string; contentType: string; size: number; content: Buffer }>;
}

export async function parseRawEmail(raw: Buffer | string): Promise<ParsedEmail> {
  const m: ParsedMail = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
  const from = m.from?.value?.[0];
  return {
    subject: (m.subject ?? "").trim(),
    from: { address: (from?.address ?? "").toLowerCase(), name: from?.name ?? "" },
    date: m.date ?? null,
    messageId: m.messageId ?? null,
    text: m.text ?? "",
    html: typeof m.html === "string" ? m.html : null,
    attachments: (m.attachments ?? [])
      .filter((a) => a.size <= 5 * 1024 * 1024)
      .map((a) => ({ filename: a.filename ?? "attachment", contentType: a.contentType, size: a.size, content: a.content })),
  };
}

/** Pasted text: optional "From:/Subject:/Date:" header lines followed by the body. */
export function parsePastedEmail(text: string, fallbackDate: Date): ParsedEmail {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const hdr: Record<string, string> = {};
  let i = 0;
  for (; i < Math.min(lines.length, 12); i++) {
    const m = lines[i].match(/^(From|To|Subject|Date|Sent|Cc):\s*(.*)$/i);
    if (!m) {
      if (lines[i].trim() === "" && Object.keys(hdr).length) i++;
      break;
    }
    hdr[m[1].toLowerCase()] = m[2].trim();
  }
  const body = Object.keys(hdr).length ? lines.slice(i).join("\n") : text;
  const fromRaw = hdr.from ?? "";
  const addr = fromRaw.match(/<([^>]+)>/)?.[1] ?? fromRaw.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? "";
  const dateStr = hdr.date ?? hdr.sent;
  const date = dateStr ? new Date(dateStr) : null;
  return {
    subject: hdr.subject ?? "",
    from: { address: addr.toLowerCase(), name: fromRaw.replace(/<[^>]+>/, "").replace(/"/g, "").trim() },
    date: date && !isNaN(date.getTime()) ? date : fallbackDate,
    messageId: null,
    text: body,
    html: null,
    attachments: [],
  };
}

export interface CleanedBody {
  latest: string;
  quotedRemoved: boolean;
  forwarded: { from?: string; date?: Date | null; subject?: string } | null;
}

const QUOTE_MARKERS = [
  /^\s*On\s.{4,300}?\bwrote:\s*$/im,
  /^\s*On\s.{4,200}\n.{0,120}\bwrote:\s*$/im,
  /^\s*-{2,}\s*Original Message\s*-{2,}/im,
  /^\s*_{10,}\s*$/m,
  /^\s*From:\s.+\n\s*(Sent|Date):\s.+\n/im,
  /^\s*Le\s.+a écrit\s*:\s*$/im,
  /^\s*Am\s.+schrieb.+:\s*$/im,
];
const FORWARD_MARKERS = [/^\s*-{5,}\s*Forwarded message\s*-{5,}\s*$/im, /^\s*Begin forwarded message:\s*$/im, /^\s*-{2,}\s*Forwarded Message\s*-{2,}\s*$/im];

function htmlWithoutQuotes(html: string): string {
  const $ = cheerio.load(html);
  $(".gmail_quote, .gmail_attr, blockquote, #divRplyFwdMsg, .yahoo_quoted, #appendonsend, .OutlookMessageHeader").each((_, el) => {
    // keep forwarded content (Gmail wraps forwards in .gmail_quote too) — handled in text pass
    const t = $(el).text();
    if (/Forwarded message/i.test(t) && !$(el).is("blockquote")) return;
    $(el).remove();
  });
  return htmlToBlocks($.html())
    .blocks.map((b) => b.text)
    .join("\n");
}

/** `timezone` reads a forwarded header's date that names no zone ("Wed, Nov 25, 2026 at 10:15 AM"). */
export function cleanEmailBody(text: string, html: string | null, timezone = "UTC"): CleanedBody {
  let body = text && text.trim().length > 20 ? text : html ? htmlWithoutQuotes(html) : text;
  body = body.replace(/\r\n/g, "\n").replace(/ /g, " ");
  let forwarded: CleanedBody["forwarded"] = null;
  // Forwarded message: if the forwarder wrote little, the forwarded content is the message.
  for (const fm of FORWARD_MARKERS) {
    const m = body.match(fm);
    if (!m || m.index === undefined) continue;
    const own = body.slice(0, m.index).trim();
    const rest = body.slice(m.index + m[0].length);
    const hdrLines = rest.split("\n").slice(0, 10);
    const hdr: Record<string, string> = {};
    let consumed = 0;
    for (const l of hdrLines) {
      consumed++;
      const h = l.match(/^\s*(From|Date|Sent|Subject|To|Cc):\s*(.*)$/i);
      if (h) hdr[h[1].toLowerCase()] = h[2].trim();
      else if (l.trim() === "" && Object.keys(hdr).length) break;
    }
    const fwdBody = rest.split("\n").slice(consumed).join("\n");
    const dateStr = hdr.date ?? hdr.sent;
    const dt = dateStr ? parseLooseDate(dateStr, timezone) : null;
    forwarded = { from: hdr.from, date: dt, subject: hdr.subject };
    body = own.length < 200 ? fwdBody : `${own}\n${fwdBody}`;
    break;
  }
  let quotedRemoved = false;
  let cut = body.length;
  for (const q of QUOTE_MARKERS) {
    const m = body.match(q);
    if (m && m.index !== undefined && m.index < cut && m.index > 0) cut = m.index;
  }
  if (cut < body.length) {
    body = body.slice(0, cut);
    quotedRemoved = true;
  }
  const lines = body.split("\n");
  const kept = lines.filter((l) => !/^\s*>/.test(l));
  if (kept.length !== lines.length) quotedRemoved = true;
  let latest = kept.join("\n");
  const sig = latest.search(/^--\s*$/m);
  if (sig > 0) latest = latest.slice(0, sig);
  return { latest: latest.replace(/\n{3,}/g, "\n\n").trim(), quotedRemoved, forwarded };
}

function parseLooseDate(s: string, timezone: string): Date | null {
  const cleaned = s.replace(/\s+at\s+/i, " ").replace(/\s*\(.*\)\s*$/, "");
  // Gmail's "Wed, Nov 25, 2026 at 10:15 AM" names no zone: read it in the student's zone, not the server's.
  const dt = DateTime.fromFormat(cleaned.trim(), "ccc, LLL d, yyyy h:mm a", { zone: timezone });
  if (dt.isValid) return dt.toJSDate();
  const d = new Date(cleaned);
  return isNaN(d.getTime()) ? null : d;
}

export type EmailClass = "canvas_notification" | "gradescope" | "class_forum" | "instructor" | "other";

/** Class forums that email their posts. Notifications come from these domains or their subdomains. */
const FORUMS: Array<[RegExp, string]> = [
  [/(^|[@.])edstem\.org$/, "Ed Discussion"],
  [/(^|[@.])piazza\.com$/, "Piazza"],
  [/(^|[@.])campuswire\.com$/, "Campuswire"],
];
export const forumName = (address: string) => FORUMS.find(([re]) => re.test(address.toLowerCase()))?.[1] ?? null;

export function classifyEmail(e: Pick<ParsedEmail, "from" | "subject">): EmailClass {
  const f = e.from.address;
  if (/instructure\.com$/.test(f) || /^(Assignment (Created|Due Date Changed|Changed|Due Date Override Changed)|Recent Canvas Notifications)\b/i.test(e.subject)) return "canvas_notification";
  if (/gradescope(email)?\.com$/.test(f) || /gradescope/i.test(e.subject)) return "gradescope";
  if (forumName(f)) return "class_forum";
  if (/\.edu$/.test(f)) return "instructor";
  return "other";
}

export interface EmailExtractContext {
  sourceType: SourceType;
  messageKey: string;
  timezone: string;
  term?: TermInfo | null;
  /** If set, only candidates whose course matches one of these codes are kept (+ course-less ones from known senders). */
  monitoredCourses?: string[];
  sourceUrl?: string | null;
  now?: Date;
}

const CANVAS_DUE_CHANGED = /^Assignment Due Date Changed:\s*(.+),\s*([^,]+)$/i;
const CANVAS_CREATED = /^Assignment Created\s*-\s*(.+),\s*([^,]+)$/i;

export interface EmailExtraction {
  candidates: Candidate[];
  classification: EmailClass;
  intent: Intent;
  referenceDate: Date;
  warnings: string[];
  quotedRemoved: boolean;
}

export function extractFromEmail(e: ParsedEmail, ctx: EmailExtractContext): EmailExtraction {
  const warnings: string[] = [];
  const cls = classifyEmail(e);
  const cleaned = cleanEmailBody(e.text, e.html, ctx.timezone);
  const refDate = cleaned.forwarded?.date ?? e.date ?? ctx.now ?? new Date();
  const reference = DateTime.fromJSDate(refDate, { zone: ctx.timezone });
  const subject = cleaned.forwarded?.subject ?? e.subject;
  const fullText = `${subject}\n${cleaned.latest}`;
  const intent = detectIntent(fullText);
  const evidenceLocationBase = { subject: e.subject, from: e.from.address, date: e.date?.toISOString(), messageId: e.messageId ?? undefined, ...(cls === "class_forum" ? { forum: forumName(e.from.address) } : {}) };
  const common = {
    sourceType: ctx.sourceType,
    sourceUrl: ctx.sourceUrl ?? null,
    sourceLabel: `${cls === "class_forum" ? `${forumName(e.from.address)} email` : "Email"}: ${e.subject || "(no subject)"}`.slice(0, 200),
    evidenceAt: toIso(reference),
  } as const;
  let candidates: Candidate[] = [];

  const links = [...fullText.matchAll(/https?:\/\/([\w.-]+)\/courses\/(\d+)\/assignments\/(\d+)/g)];
  const canvasLink = links[0];

  // ── Canvas notification templates ──
  const changed = subject.match(CANVAS_DUE_CHANGED);
  const created = subject.match(CANVAS_CREATED);
  if (cls === "canvas_notification" && (changed || created)) {
    const [, title, courseName] = (changed ?? created)!;
    const after = cleaned.latest.split(/has changed to:|due:/i)[1] ?? cleaned.latest;
    const d = findDates(after.split(/click here/i)[0], { reference, timezone: ctx.timezone, term: ctx.term })[0];
    const noDue = /No Due Date|Multiple Dates/i.test(after);
    candidates.push({
      ...common,
      externalId: `${ctx.messageKey}:canvas`,
      crossKeys: canvasLink ? [`canvas:${canvasLink[1]}:assignment:${canvasLink[3]}`] : [],
      course: { name: courseName.trim(), code: findCourseCodes(courseName)[0] ?? undefined, canvasCourseId: canvasLink?.[2] },
      title: cleanTitle(title),
      type: inferType(title) === "other" ? "assignment" : inferType(title),
      dueAt: d && !noDue ? toIso(d.at) : null,
      allDay: d ? !d.hasTime : true,
      timezone: ctx.timezone,
      dateStatus: d && !noDue ? (d.hasTime ? "confirmed" : "time_assumed") : "tbd",
      dateText: noDue ? "No due date (Canvas)" : null,
      url: canvasLink ? canvasLink[0] : null,
      intent: changed ? "extension" : "new",
      evidence: `${subject} — ${after.trim().split("\n").filter(Boolean)[0] ?? ""}`.slice(0, 400),
      evidenceLocation: evidenceLocationBase,
      confidence: d ? 0.92 : 0.7,
      extractor: "structured",
    });
    return { candidates, classification: cls, intent: changed ? "extension" : "new", referenceDate: refDate, warnings, quotedRemoved: cleaned.quotedRemoved };
  }

  // ── Gradescope submission / grade notifications (heuristic) ──
  if (cls === "gradescope" && (intent === "submission" || /graded|grades? (?:are|have been) (?:published|released)/i.test(fullText))) {
    const graded = /graded|grades? (?:are|have been) (?:published|released)/i.test(fullText) && intent !== "submission";
    const titleMatch =
      fullText.match(/(?:submitted|submission (?:to|for)|submitting|graded)\s+(?:your\s+)?(?:assignment\s+)?[“"']?([^“”"'\n]{2,80}?)[”"']?\s+(?:for|in|on|has|was|\.|\n)/i) ??
      fullText.match(/[“"]([^”"]{2,80})[”"]/);
    const gsLink = fullText.match(/https?:\/\/(?:www\.)?gradescope\.com\/courses\/(\d+)\/assignments\/(\d+)/);
    const code = findCourseCodes(fullText)[0];
    if (titleMatch) {
      candidates.push({
        ...common,
        sourceType: ctx.sourceType === "gmail" ? "gradescope_email" : ctx.sourceType,
        externalId: `${ctx.messageKey}:gradescope`,
        crossKeys: gsLink ? [`gradescope:assignment:${gsLink[2]}`] : [],
        course: code || gsLink ? { code, gradescopeCourseId: gsLink?.[1] } : undefined,
        title: cleanTitle(titleMatch[1]),
        type: inferType(titleMatch[1]) === "other" ? "assignment" : inferType(titleMatch[1]),
        dateStatus: "tbd",
        timezone: ctx.timezone,
        submissionStatus: graded ? "graded" : "submitted",
        intent: "submission",
        url: gsLink?.[0] ?? null,
        evidence: fullText.replace(/\s+/g, " ").slice(0, 300),
        evidenceLocation: evidenceLocationBase,
        confidence: gsLink ? 0.85 : 0.7,
        extractor: "rules",
        warnings: ["Gradescope email parsed heuristically (no official template available)."],
      });
      return { candidates, classification: cls, intent: "submission", referenceDate: refDate, warnings, quotedRemoved: cleaned.quotedRemoved };
    }
  }

  // ── Generic: instructor announcements, Campuswire, reminders ──
  const subjectCodes = findCourseCodes(subject);
  const bodyCodes = findCourseCodes(cleaned.latest);
  const code = subjectCodes[0] ?? bodyCodes[0];
  const ex = extractDeadlines(blocksFromPlainText(fullText), {
    reference,
    timezone: ctx.timezone,
    term: ctx.term,
    sourceType: ctx.sourceType,
    externalIdPrefix: ctx.messageKey,
    course: code ? { code } : undefined,
    sourceUrl: ctx.sourceUrl ?? null,
    sourceLabel: common.sourceLabel,
    evidenceAt: common.evidenceAt,
    mode: "message",
    intent,
    perItemIntent: cls === "class_forum",
    evidenceLocationBase,
  });
  candidates = ex.candidates.map((c) => ({
    ...c,
    crossKeys: canvasLink && ex.candidates.length === 1 ? [`canvas:${canvasLink[1]}:assignment:${canvasLink[3]}`] : c.crossKeys,
    // Unknown senders are less trustworthy than course staff / platforms. A forum emails student posts
    // as well as staff announcements (routeCandidates sends those to Review).
    confidence: cls === "other" || cls === "class_forum" ? Math.min(c.confidence, 0.6) : c.confidence,
  }));
  if (ctx.monitoredCourses?.length) {
    const allowed = new Set(ctx.monitoredCourses);
    candidates = candidates.filter((c) => !c.course?.code || allowed.has(c.course.code));
  }

  // .ics attachments (calendar invites for exams, etc.)
  for (const a of e.attachments) {
    if (/calendar|ics/i.test(a.contentType) || /\.ics$/i.test(a.filename)) {
      try {
        const r = parseIcs(a.content.toString("utf8"), { timezone: ctx.timezone, now: refDate, sourceType: ctx.sourceType, includeAllEvents: true });
        warnings.push(...r.warnings.map((w) => `Attachment ${a.filename}: ${w}`));
        candidates.push(...r.candidates.map((c) => ({ ...c, externalId: `${ctx.messageKey}:ics:${c.externalId}`, crossKeys: c.crossKeys, evidenceLocation: { ...c.evidenceLocation, ...evidenceLocationBase, attachment: a.filename } })));
      } catch (err) {
        warnings.push(`Attachment ${a.filename}: ${(err as Error).message}`);
      }
    }
  }
  return { candidates, classification: cls, intent, referenceDate: refDate, warnings: [...warnings, ...ex.warnings], quotedRemoved: cleaned.quotedRemoved };
}
