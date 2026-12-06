/**
 * Gradescope — user-initiated page import (no credentials, no automated requests to Gradescope).
 *
 * Gradescope has no official student API and its robots.txt disallows /courses/. The student saves
 * their own course page ("Save Page As… → Webpage, HTML only") or copies the assignments table,
 * and we parse it locally. Selectors follow the structure documented by the open-source
 * nyuoss/gradescope-api parser: tr[role=row] → th (name/link) + td (status) + td with
 * time.submissionTimeChart--releaseDate / --dueDate[datetime] (second dueDate = late due date).
 */
import * as cheerio from "cheerio";
import { DateTime } from "luxon";
import { findDates, toIso, type DateContext } from "../core/dates";
import { cleanTitle, findCourseCodes, inferType } from "../core/normalize";
import type { AdapterResult, Candidate, SubmissionStatus } from "../core/types";

function parseGsDatetime(s: string | undefined, zone: string): string | null {
  if (!s) return null;
  // e.g. "2026-12-01 23:59:00 -0800" or ISO
  const fmts = ["yyyy-MM-dd HH:mm:ss ZZZ", "yyyy-MM-dd HH:mm:ss Z", "yyyy-MM-dd'T'HH:mm:ssZZ"];
  for (const f of fmts) {
    const d = DateTime.fromFormat(s.trim(), f, { setZone: true });
    if (d.isValid) return toIso(d.setZone(zone));
  }
  const iso = DateTime.fromISO(s.trim(), { setZone: true });
  return iso.isValid ? toIso(iso.setZone(zone)) : null;
}

function statusFrom(text: string): SubmissionStatus {
  const t = text.trim().toLowerCase();
  if (/^\d+(\.\d+)?\s*\/\s*\d+/.test(t)) return "graded";
  if (/submitted/.test(t)) return "submitted";
  if (/no submission|not submitted/.test(t)) return "not_submitted";
  if (/late/.test(t)) return "late";
  return "unknown";
}

export function parseGradescopeHtml(html: string, opts: { timezone: string; pageUrl?: string | null }): AdapterResult {
  const $ = cheerio.load(html);
  const warnings: string[] = [];
  const courseTitle = $(".courseHeader--title").first().text().trim() || $("h1").first().text().trim() || $("title").text().replace(/\|?\s*Gradescope.*$/i, "").trim();
  const courseTerm = $(".courseHeader--term").first().text().trim();
  // Course id from canonical/link/form URLs.
  const anyHref = $('a[href*="/courses/"]').first().attr("href") ?? opts.pageUrl ?? "";
  const courseId = anyHref.match(/\/courses\/(\d+)/)?.[1] ?? null;
  const rows = $("tr[role=row]").toArray();
  const candidates: Candidate[] = [];
  for (const tr of rows) {
    const th = $(tr).find("th").first();
    if (!th.length) continue;
    const name = cleanTitle(th.text());
    if (!name || /^name$/i.test(name)) continue;
    const link = th.find("a[href]").attr("href");
    const button = th.find("button[data-assignment-id]").attr("data-assignment-id");
    const assignmentId = link?.match(/\/assignments\/(\d+)/)?.[1] ?? button ?? null;
    const tds = $(tr).find("td").toArray();
    const statusText = tds[0] ? $(tds[0]).text() : "";
    const release = $(tr).find(".submissionTimeChart--releaseDate").attr("datetime");
    const dues = $(tr)
      .find(".submissionTimeChart--dueDate")
      .toArray()
      .map((el) => $(el).attr("datetime"));
    const dueAt = parseGsDatetime(dues[0], opts.timezone);
    const lateDueAt = parseGsDatetime(dues[1], opts.timezone);
    const type = inferType(name) === "other" ? "assignment" : inferType(name);
    const url = assignmentId && courseId ? `https://www.gradescope.com/courses/${courseId}/assignments/${assignmentId}` : null;
    candidates.push({
      sourceType: "gradescope_import",
      externalId: assignmentId ? `gs:${courseId ?? "x"}:${assignmentId}` : `gs:${courseId ?? "x"}:${name.toLowerCase()}`,
      crossKeys: assignmentId ? [`gradescope:assignment:${assignmentId}`] : [],
      course: { name: courseTitle || undefined, code: findCourseCodes(courseTitle)[0], gradescopeCourseId: courseId ?? undefined, aliases: courseTerm ? [`${courseTitle} ${courseTerm}`] : [] },
      title: name,
      type,
      releaseAt: parseGsDatetime(release, opts.timezone),
      dueAt,
      lateDueAt,
      timezone: opts.timezone,
      dateStatus: dueAt ? "confirmed" : "tbd",
      submissionStatus: statusFrom(statusText),
      url,
      evidence: `${name} — ${statusText.trim() || "status n/a"} — due ${dues[0] ?? "n/a"}${dues[1] ? `, late due ${dues[1]}` : ""}`,
      evidenceLocation: { gradescopeCourseId: courseId, assignmentId },
      sourceUrl: url,
      sourceLabel: `Gradescope page: ${courseTitle || "course"}`,
      confidence: dueAt ? 0.95 : 0.7,
      extractor: "structured",
    });
  }
  if (rows.length === 0) warnings.push("No Gradescope assignment table found. Save the course page while logged in (the page that lists assignments), or paste the table text instead.");
  if (candidates.length && !courseId) warnings.push("Course id not found in the page; matching will rely on course name.");
  return { candidates, snapshotIds: candidates.map((c) => c.externalId), warnings, meta: { courseTitle, courseId, rows: rows.length } };
}

/**
 * Pasted table text (Cmd+A/Cmd+C on the course page). Typical copy looks like:
 *   Homework 3: Shell Scripting\tSubmitted\tNov 24 at 12:00AM\tDec 01 at 11:59PM\nLate Due Date: Dec 03 at 11:59PM
 */
export function parseGradescopeText(text: string, opts: { timezone: string; courseName?: string; reference?: Date; term?: DateContext["term"] }): AdapterResult {
  const ctx: DateContext = { reference: DateTime.fromJSDate(opts.reference ?? new Date(), { zone: opts.timezone }), timezone: opts.timezone, term: opts.term };
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  const STATUS = /^(submitted|no submission|not submitted|graded|\d+(\.\d+)?\s*\/\s*\d+(\.\d+)?)$/i;
  let cur: { name: string; status?: string; dates: string[]; late?: string } | null = null;
  const flush = () => {
    if (!cur) return;
    const ds = cur.dates.flatMap((d) => findDates(d, ctx));
    const lateD = cur.late ? findDates(cur.late, ctx)[0] : undefined;
    // Gradescope shows release first, then due.
    const release = ds.length >= 2 ? ds[0] : undefined;
    const due = ds.length >= 2 ? ds[1] : ds[0];
    const type = inferType(cur.name) === "other" ? "assignment" : inferType(cur.name);
    candidates.push({
      sourceType: "gradescope_import",
      externalId: `gs-text:${(opts.courseName ?? "").toLowerCase()}:${cur.name.toLowerCase()}`,
      course: opts.courseName ? { name: opts.courseName, code: findCourseCodes(opts.courseName)[0] } : undefined,
      title: cur.name,
      type,
      releaseAt: release ? toIso(release.at) : null,
      dueAt: due ? toIso(due.at) : null,
      lateDueAt: lateD ? toIso(lateD.at) : null,
      ...(lateD && !lateD.hasTime && { lateAllDay: true }),
      allDay: due ? !due.hasTime : true,
      timezone: opts.timezone,
      dateStatus: due ? (due.hasTime ? "confirmed" : "time_assumed") : "tbd",
      submissionStatus: cur.status ? statusFrom(cur.status) : "unknown",
      evidence: [cur.name, cur.status, ...cur.dates, cur.late].filter(Boolean).join(" · ").slice(0, 400),
      sourceLabel: `Gradescope (pasted): ${opts.courseName ?? "course"}`,
      confidence: due ? 0.85 : 0.5,
      extractor: "rules",
    });
    cur = null;
  };
  for (const raw of lines) {
    const cells = raw.split(/\t+/).map((c) => c.trim()).filter(Boolean);
    for (const line of cells) {
      if (/^(name|status|released|due \(.*\)|due)$/i.test(line)) continue;
      const late = line.match(/^late due date:\s*(.+)$/i);
      if (late && cur) {
        cur.late = late[1];
        continue;
      }
      if (STATUS.test(line) && cur) {
        cur.status = line;
        continue;
      }
      if (findDates(line, ctx).length && cur && line.length < 60) {
        cur.dates.push(line);
        continue;
      }
      flush();
      cur = { name: cleanTitle(line), dates: [] };
    }
  }
  flush();
  const real = candidates.filter((c) => c.dueAt || /homework|hw|assignment|project|lab|quiz|exam|midterm|final|problem/i.test(c.title));
  if (real.length === 0) warnings.push("Couldn't recognise any assignments in the pasted text.");
  return { candidates: real, warnings };
}
