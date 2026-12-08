import { parse } from "csv-parse/sync";
import { DateTime } from "luxon";
import { findDates, normalizeDateText, type DateContext } from "../core/dates";
import { documentHash } from "../core/extract";
import { extractNumber, inferType } from "../core/normalize";
import type { Candidate } from "../core/types";
import { ApiError } from "../errors";

const MAX_ROWS = 500;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const NUMERIC_DATE = /^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{4}|\d{2}))?(?=$|[\sT,])/;
type DayOrder = "month-first" | "day-first";

/**
 * Sheets copy dates as the column displays them. "2/3/2027" alone could be Feb 3 or Mar 2, but a
 * column that also holds "1/15/2027" is month-first. One order across the column settles the rest;
 * a column that contains both orders, or no telling row, stays unresolved.
 */
function columnOrder(values: string[]): { order: DayOrder; example: string } | null {
  let monthFirst: string | null = null;
  let dayFirst: string | null = null;
  for (const value of values) {
    const m = NUMERIC_DATE.exec(value.trim());
    if (!m) continue;
    if (+m[2] > 12 && +m[1] <= 12) monthFirst ??= value.trim();
    if (+m[1] > 12 && +m[2] <= 12) dayFirst ??= value.trim();
  }
  if (!!monthFirst === !!dayFirst) return null;
  return monthFirst ? { order: "month-first", example: monthFirst } : { order: "day-first", example: dayFirst! };
}

/** "2/3/2027 11:59 PM" read month-first → "Feb 3, 2027 11:59 PM". */
function spellMonth(value: string, order: DayOrder): string {
  const m = NUMERIC_DATE.exec(value);
  if (!m) return value;
  const [month, day] = order === "month-first" ? [+m[1], +m[2]] : [+m[2], +m[1]];
  if (month < 1 || month > 12 || day < 1 || day > 31) return value;
  const year = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : null;
  return `${MONTHS[month - 1]} ${day}${year ? `, ${year}` : ""}${value.slice(m[0].length)}`;
}

function dueCell(value: string, ctx: DateContext, order?: DayOrder): Pick<Candidate, "dueAt" | "allDay" | "dateStatus" | "warnings"> & { orderUsed?: boolean } {
  const unknown = { dateStatus: "tbd" as const, dueAt: null };
  if (!value || /^(?:tba|tbd|to be (?:determined|announced))$/i.test(value)) return unknown;
  const unclear = { ...unknown, warnings: ["Check the original date. Use YYYY-MM-DD for an unambiguous day."] };
  if (/^\d{4}-\d{2}-\d{2}(?:$|[ T]\d)/.test(value)) {
    const parsed = DateTime.fromISO(value.replace(" ", "T"), { zone: ctx.timezone });
    if (!DateTime.fromISO(value.slice(0, 10)).isValid) return unclear;
    if (parsed.isValid) {
      const allDay = value.length === 10;
      return { dueAt: (allDay ? parsed.set({ hour: 23, minute: 59 }) : parsed).toUTC().toISO(), allDay, dateStatus: allDay ? "time_assumed" : "confirmed" };
    }
  }
  const numeric = /^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-]|$|[\sT,])/.exec(value);
  let text = value;
  let orderUsed = false;
  if (numeric && +numeric[1] <= 12 && +numeric[2] <= 12 && +numeric[1] !== +numeric[2]) {
    if (!order) return unclear;
    text = spellMonth(value, order);
    orderUsed = text !== value;
    if (!orderUsed) return unclear;
  }
  const [d, second] = findDates(text, ctx);
  if (!d || second || d.end || d.ambiguous || !d.at.isValid || d.relative || d.text !== normalizeDateText(text)) return unclear;
  return { dueAt: d.at.toUTC().toISO(), allDay: !d.hasTime, dateStatus: d.hasTime ? "confirmed" : "time_assumed", warnings: d.warnings, orderUsed };
}

export function parseScheduleTable(text: string, ctx: DateContext, label: string, fallbackCourse?: string | null) {
  let rows: string[][];
  try {
    const firstLine = text.split(/\r?\n/, 1)[0];
    rows = parse(text, { bom: true, delimiter: firstLine.includes("\t") ? "\t" : ",", trim: true, relax_column_count_less: true, max_record_size: 32_768, to: MAX_ROWS + 2 });
  } catch {
    throw new ApiError(422, "The table could not be read. Check the columns and quotes, or copy the cells directly from your sheet.");
  }
  if (rows.length > MAX_ROWS + 1) throw new ApiError(413, "Import up to 500 schedule rows at a time.");
  const headers = (rows.shift() ?? []).map(h => h.trim().toLowerCase().replace(/[_-]+/g, " "));
  const titleCol = headers.findIndex(h => /^(title|name|assignment(?: name)?|task(?: name)?|deliverable|作业|标题)$/.test(h));
  const explicitDue = headers.findIndex(h => /^(due(?: date| at)?|deadline|截止日期|截止时间)$/.test(h));
  const scheduleDate = headers.indexOf("date");
  const dueCol = explicitDue >= 0 ? explicitDue : scheduleDate;
  const courseCol = headers.findIndex(h => /^(course(?: code)?|class|subject|课程)$/.test(h));
  const dueTime = headers.indexOf("due time");
  // With a separate schedule date, an unqualified time can belong to the class meeting.
  const hasOtherDate = headers.some((header, i) => i !== dueCol && /\bdate\b/.test(header));
  const timeCol = dueTime < 0 && !hasOtherDate ? headers.findIndex(h => /^(time|时间)$/.test(h)) : dueTime;
  if (titleCol < 0 || dueCol < 0) throw new ApiError(422, "Include a Title and a Due date column. Course and Time are optional.");
  const candidates: Candidate[] = [];
  const seen = new Map<string, number>();
  const warnings: string[] = [];
  const order = columnOrder(rows.map(cells => cells[dueCol] ?? ""));
  let orderUsed = false;
  for (const [i, cells] of rows.entries()) {
    if (cells.every(c => !c.trim())) continue;
    const row = i + 2;
    const title = cells[titleCol]?.trim();
    if (!title) { warnings.push(`Row ${row} has no title and was skipped.`); continue; }
    if (title.length > 300) throw new ApiError(422, `Shorten the title in row ${row} to 300 characters.`);
    const course = cells[courseCol]?.trim() || fallbackCourse?.trim() || "";
    if (course.length > 60) throw new ApiError(422, `Use a course code of up to 60 characters in row ${row}.`);
    const dateText = [cells[dueCol], cells[timeCol]].map(v => v?.trim()).filter(Boolean).join(" ");
    if (dateText.length > 200) throw new ApiError(422, `Check the due date in row ${row}.`);
    const { orderUsed: used, ...when } = dueCell(dateText, ctx, order?.order);
    orderUsed ||= !!used;
    const key = documentHash(JSON.stringify([ctx.term?.startDate, course.toLowerCase(), title.toLowerCase()]));
    candidates.push({
      sourceType: "schedule_table", externalId: key, title, type: inferType(title), number: extractNumber(title),
      course: course ? { code: course } : null, ...when, timezone: ctx.timezone, dateText: dateText || null,
      sourceLabel: label, evidence: `Row ${row} · ${[title, dateText, course].filter(Boolean).join(" · ")}`,
      evidenceLocation: { row }, confidence: when.warnings?.length ? 0.4 : 0.9, extractor: "structured",
    });
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  if (order && orderUsed) {
    warnings.push(`Dates like 2/3 were read ${order.order === "month-first" ? "month first (Feb 3)" : "day first (2 Mar)"}, matching ${order.example} in the same column. Check them before importing.`);
  }
  for (const c of candidates) {
    if (seen.get(c.externalId)! > 1) {
      c.seriesKey = c.externalId;
      c.externalId += ":" + documentHash(c.dueAt ?? c.dateText ?? "tbd");
    }
  }
  return { candidates, warnings };
}
