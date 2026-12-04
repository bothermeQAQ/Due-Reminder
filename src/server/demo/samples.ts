/**
 * Clearly-labelled sample files for Demo Mode and tests. Dates are generated relative to a
 * "demo term" around the given date so the demo always shows upcoming, due-today and overdue items.
 * All courses are fictional ("DATA 101", "STAT 202") and every file says SAMPLE.
 */
import { DateTime } from "luxon";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { TermInfo } from "../core/types";

export const DEMO_TZ = "America/Los_Angeles";

/** The name a school would give a term starting then, e.g. "Fall 2026" or "Winter 2027". */
function seasonName(start: DateTime): string {
  const m = start.month;
  if (m >= 9 && m <= 11) return `Fall ${start.year}`;
  if (m >= 3 && m <= 5) return `Spring ${start.year}`;
  if (m >= 6 && m <= 8) return `Summer ${start.year}`;
  return `Winter ${m === 12 ? start.year + 1 : start.year}`;
}

export function demoTerm(now: Date = new Date()): TermInfo {
  const n = DateTime.fromJSDate(now, { zone: DEMO_TZ });
  const week1 = n.startOf("week").minus({ weeks: 6 }); // Monday, 6 weeks ago → "now" is in week 7
  return {
    name: seasonName(week1),
    startDate: week1.minus({ days: 3 }).toISODate()!,
    endDate: week1.plus({ weeks: 11 }).minus({ days: 1 }).toISODate()!,
    week1Start: week1.toISODate()!,
    finalsStart: week1.plus({ weeks: 10 }).toISODate()!,
    finalsEnd: week1.plus({ weeks: 11 }).minus({ days: 2 }).toISODate()!,
    timezone: DEMO_TZ,
  };
}

const w = (term: TermInfo, week: number, weekday: number) => DateTime.fromISO(term.week1Start!, { zone: DEMO_TZ }).plus({ weeks: week - 1, days: weekday });
const fmt = (d: DateTime) => d.toFormat("cccc, LLLL d");
const fmtShort = (d: DateTime) => d.toFormat("LLL d");

export interface SyllabusContent {
  title: string;
  paragraphs: string[];
  table: { header: string[]; rows: string[][] };
  closing: string[];
}

export function sampleSyllabus(term: TermInfo): SyllabusContent {
  return {
    title: `DATA 101: Introduction to Data Tools - ${term.name}`,
    paragraphs: [
      "SAMPLE SYLLABUS - generated for Due Reminder demo mode. Not a real course.",
      "Instructor: Dr. Sample Person (sample@example.edu). Lectures Tue/Thu 5:00-6:20 PM.",
      "Weekly reading responses are due every Sunday at 11:59 PM on the course site.",
      `Midterm Exam: ${fmt(w(term, 5, 3))}, 5:00-6:20 PM in Sample Hall 101.`,
      "Exam 2 date: TBA (will be announced in lecture).",
      "Final Exam during finals week (time to be confirmed by the registrar).",
      `Final Project due ${fmt(w(term, 10, 4))} at 11:59 PM (Late Deadline: ${fmt(w(term, 11, 0))} at 11:59 PM).`,
    ],
    table: {
      header: ["Week", "Date", "Topic", "Due"],
      rows: [
        ["1", fmtShort(w(term, 1, 1)), "Course overview", "-"],
        ["2", fmtShort(w(term, 2, 1)), "The command line", `Homework 1 (${fmtShort(w(term, 2, 1))}, 11:59 PM)`],
        ["3", fmtShort(w(term, 3, 1)), "Version control", `Homework 2 (${fmtShort(w(term, 3, 1))}, 11:59 PM); Quiz 1`],
        ["4", fmtShort(w(term, 4, 1)), "Environments", `Lab 1 due ${fmtShort(w(term, 4, 4))} at 5 PM`],
        ["5", "", "Testing", "Project proposal"],
        ["7", fmtShort(w(term, 7, 1)), "Automation", `Homework 3 (${fmtShort(w(term, 7, 1))}, 11:59 PM)`],
        ["8", fmtShort(w(term, 8, 1)), "Deployment", `Homework 4 (${fmtShort(w(term, 8, 1))}, 11:59 PM)`],
      ],
    },
    closing: ["Late policy: 4 slip days for the term.", "SAMPLE - end of syllabus."],
  };
}

export async function renderSyllabusPdf(content: SyllabusContent): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle("SAMPLE syllabus - DATA 101");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([612, 792]);
  let y = 740;
  const line = (text: string, size = 11, f = font, x = 56) => {
    if (y < 70) {
      page = pdf.addPage([612, 792]);
      y = 740;
    }
    page.drawText(text, { x, y, size, font: f, color: rgb(0.1, 0.1, 0.1) });
  };
  line(content.title, 16, bold);
  y -= 30;
  for (const p of content.paragraphs) {
    // naive wrap at ~90 chars
    const words = p.split(" ");
    let cur = "";
    for (const word of words) {
      if ((cur + " " + word).length > 88) {
        line(cur.trim());
        y -= 15;
        cur = "";
      }
      cur += " " + word;
    }
    if (cur.trim()) {
      line(cur.trim());
      y -= 22;
    }
  }
  y -= 6;
  line("Schedule", 13, bold);
  y -= 22;
  const cols = [56, 110, 190, 330];
  content.table.header.forEach((h, i) => line(h, 11, bold, cols[i]));
  y -= 18;
  for (const row of content.table.rows) {
    row.forEach((cell, i) => cell && line(cell, 10, font, cols[i]));
    y -= 17;
  }
  y -= 14;
  for (const c of content.closing) {
    line(c);
    y -= 16;
  }
  return pdf.save();
}

/** A scanned-looking PDF: the same content rendered to a raster image (no text layer). */
export async function renderScannedSyllabusPdf(content: SyllabusContent): Promise<Uint8Array> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const scale = 2;
  const canvas = createCanvas(612 * scale, 792 * scale);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fbfaf7";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111";
  let y = 70 * scale;
  ctx.font = `bold ${16 * scale}px sans-serif`;
  ctx.fillText(content.title, 56 * scale, y);
  y += 34 * scale;
  ctx.font = `${11 * scale}px sans-serif`;
  for (const p of [...content.paragraphs, ...content.table.rows.map((r) => `Week ${r[0]}: ${r.slice(1).filter((c) => c && c !== "-").join(" - ")}`), ...content.closing]) {
    let cur = "";
    for (const word of p.split(" ")) {
      if ((cur + " " + word).trim().length > 82) {
        ctx.fillText(cur.trim(), 56 * scale, y);
        y += 20 * scale;
        cur = "";
      }
      cur += " " + word;
    }
    if (cur.trim()) {
      ctx.fillText(cur.trim(), 56 * scale, y);
      y += 20 * scale;
    }
  }
  const png = await canvas.encode("png");
  const pdf = await PDFDocument.create();
  pdf.setTitle("SAMPLE scanned syllabus - DATA 101");
  const img = await pdf.embedPng(png);
  const page = pdf.addPage([612, 792]);
  page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
  return pdf.save();
}

const icsDate = (d: DateTime) => d.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");

export function sampleCanvasIcs(term: TermInfo, now: Date = new Date()): string {
  const host = "canvas.example.edu";
  const ev = (uid: string, summary: string, start: DateTime, courseId: string, frag: string, end?: DateTime) =>
    [
      "BEGIN:VEVENT",
      `DTSTART:${icsDate(start)}`,
      `DTEND:${icsDate(end ?? start)}`,
      `DTSTAMP:${icsDate(DateTime.fromJSDate(now).minus({ days: 3 }))}`,
      `UID:${uid}`,
      `SUMMARY:${summary}`,
      `URL;VALUE=URI:https://${host}/calendar?include_contexts=course_${courseId}&month=${start.month}&year=${start.year}#${frag}`,
      "END:VEVENT",
    ].join("\r\n");
  const at = (week: number, wd: number, h: number, m: number) => w(term, week, wd).set({ hour: h, minute: m });
  const today = DateTime.fromJSDate(now, { zone: DEMO_TZ });
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Due Reminder//SAMPLE Canvas feed//EN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:SAMPLE Student Calendar (Canvas)",
    ev("event-assignment-90001", "Homework 3 [DATA101_SAMPLE]", at(7, 1, 23, 59), "9101", "assignment_90001"),
    ev("event-assignment-90002", "Homework 4 [DATA101_SAMPLE]", at(8, 1, 23, 59), "9101", "assignment_90002"),
    ev("event-assignment-90003", "Lab 2: Pipelines [STAT202_SAMPLE]", today.set({ hour: 23, minute: 59 }), "9202", "assignment_90003"),
    ev("event-assignment-90004", "Problem Set 5 [STAT202_SAMPLE]", today.plus({ days: 2 }).set({ hour: 17, minute: 0 }), "9202", "assignment_90004"),
    ev("event-calendar-event-91001", "Midterm Exam [STAT202_SAMPLE]", today.plus({ days: 9 }).set({ hour: 10, minute: 0 }), "9202", "calendar_event_91001", today.plus({ days: 9 }).set({ hour: 11, minute: 20 })),
    ev("event-calendar-event-91002", "Lecture 14: Review [STAT202_SAMPLE]", today.plus({ days: 1 }).set({ hour: 10, minute: 0 }), "9202", "calendar_event_91002"),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

export function sampleExtensionEml(term: TermInfo, now: Date = new Date()): string {
  const sent = DateTime.fromJSDate(now, { zone: DEMO_TZ }).minus({ hours: 2 });
  return [
    "From: Dr. Sample Person <sample@example.edu>",
    "To: demo-students@example.edu",
    "Subject: [DATA 101] SAMPLE: Homework 3 deadline extended",
    `Date: ${sent.toRFC2822()}`,
    "Message-ID: <sample-extension@example.edu>",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hi all (this is a SAMPLE email for the Due Reminder demo),",
    "",
    `Homework 3 has been extended to ${w(term, 7, 2).toFormat("cccc, LLLL d")} at 11:59 PM because of the server outage.`,
    "",
    "Best,",
    "Dr. Sample",
    "",
    `On ${sent.minus({ days: 3 }).toFormat("ccc, LLL d, yyyy")} at 9:00 AM Dr. Sample Person <sample@example.edu> wrote:`,
    `> Reminder: Homework 3 is due ${w(term, 7, 1).toFormat("cccc, LLLL d")} at 11:59 PM.`,
    "",
  ].join("\r\n");
}

export function sampleGradescopeHtml(term: TermInfo): string {
  const dt = (d: DateTime) => d.toFormat("yyyy-MM-dd HH:mm:ss ZZZ");
  const row = (id: string, name: string, status: string, rel: DateTime, due: DateTime, late?: DateTime) => `
    <tr role="row"><th scope="row"><a href="/courses/555000/assignments/${id}/submissions/1">${name}</a></th>
    <td class="submissionStatus">${status}</td>
    <td><time class="submissionTimeChart--releaseDate" datetime="${dt(rel)}"></time><time class="submissionTimeChart--dueDate" datetime="${dt(due)}"></time>${late ? `<time class="submissionTimeChart--dueDate" datetime="${dt(late)}"></time>` : ""}</td></tr>`;
  return `<!DOCTYPE html><html><head><title>DATA 101 | Gradescope (SAMPLE)</title></head><body>
  <h1 class="courseHeader--title">DATA 101</h1><div class="courseHeader--term">${term.name}</div>
  <p>SAMPLE saved Gradescope page for the Due Reminder demo.</p>
  <table><thead><tr role="row"><th>Name</th><th>Status</th><th>Released / Due</th></tr></thead><tbody>
  ${row("70003", "Homework 3", "Submitted", w(term, 6, 1), w(term, 7, 1).set({ hour: 23, minute: 59 }), w(term, 7, 3).set({ hour: 23, minute: 59 }))}
  ${row("70004", "Homework 4", "No Submission", w(term, 7, 1), w(term, 8, 1).set({ hour: 23, minute: 59 }))}
  </tbody></table></body></html>`;
}

export const SAMPLE_FILES = [
  { id: "schedule.csv", label: "Sample course spreadsheet", contentType: "text/csv" },
  { id: "syllabus.pdf", label: "Sample syllabus (text PDF)", contentType: "application/pdf" },
  { id: "syllabus-scanned.pdf", label: "Sample syllabus (scanned PDF, needs OCR)", contentType: "application/pdf" },
  { id: "canvas-feed.ics", label: "Sample Canvas calendar feed (.ics)", contentType: "text/calendar" },
  { id: "extension.eml", label: "Sample instructor extension email (.eml)", contentType: "message/rfc822" },
  { id: "gradescope.html", label: "Sample saved Gradescope page (.html)", contentType: "text/html" },
] as const;

export async function buildSampleFile(id: string, now: Date = new Date()): Promise<{ body: Uint8Array | string; contentType: string; filename: string } | null> {
  const term = demoTerm(now);
  switch (id) {
    case "schedule.csv": {
      const day = DateTime.fromJSDate(now, { zone: DEMO_TZ }).plus({ days: 5 }).toISODate();
      return { body: `Title,Due date,Time,Course\nProject proposal,${day},17:00,DEMO 101\nLab portfolio,TBD,,DEMO 101\n`, contentType: "text/csv", filename: "SAMPLE-course-schedule.csv" };
    }
    case "syllabus.pdf":
      return { body: await renderSyllabusPdf(sampleSyllabus(term)), contentType: "application/pdf", filename: "SAMPLE-data101-syllabus.pdf" };
    case "syllabus-scanned.pdf":
      return { body: await renderScannedSyllabusPdf(sampleSyllabus(term)), contentType: "application/pdf", filename: "SAMPLE-data101-syllabus-scanned.pdf" };
    case "canvas-feed.ics":
      return { body: sampleCanvasIcs(term, now), contentType: "text/calendar", filename: "SAMPLE-canvas-feed.ics" };
    case "extension.eml":
      return { body: sampleExtensionEml(term, now), contentType: "message/rfc822", filename: "SAMPLE-extension.eml" };
    case "gradescope.html":
      return { body: sampleGradescopeHtml(term), contentType: "text/html", filename: "SAMPLE-gradescope-data101.html" };
    default:
      return null;
  }
}
