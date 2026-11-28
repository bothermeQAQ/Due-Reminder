/**
 * Demo Mode: an isolated, temporary sandbox user (deleted after 24h) seeded by running the *real*
 * parsers on clearly-labelled sample files. Demo users can't connect real accounts and never send
 * email/push. Courses are fictional (DEMO 101 / DEMO 202).
 */
import { eq } from "drizzle-orm";
import { DateTime } from "luxon";
import type { DB } from "../db/client";
import * as s from "../db/schema";
import { blocksFromPlainText } from "../core/extract";
import { parseIcs } from "../adapters/canvas-ics";
import { extractFromEmail, parseRawEmail } from "../adapters/email";
import { parseGradescopeHtml } from "../adapters/gradescope";
import { extractSyllabus, readPdf } from "../adapters/syllabus";
import { ingestCandidates } from "../engine/ingest";
import { createBatch } from "./imports";
import { hashPassword } from "../auth/password";
import { randomToken } from "../security/crypto";
import { DEMO_TZ, demoTerm, renderSyllabusPdf, sampleCanvasIcs, sampleExtensionEml, sampleGradescopeHtml, sampleSyllabus } from "../demo/samples";
import { queueNotification } from "../notifications/queue";

export async function createDemoUser(db: DB, opts: { email?: string; password?: string; persistent?: boolean } = {}): Promise<s.User> {
  const now = new Date();
  const term = demoTerm(now);
  const [u] = await db
    .insert(s.users)
    .values({
      email: opts.email ?? `demo-${randomToken(6).toLowerCase()}@demo.local`,
      name: "Demo Student",
      passwordHash: opts.password ? await hashPassword(opts.password) : null,
      timezone: DEMO_TZ,
      isDemo: true,
      demoExpiresAt: opts.persistent ? null : new Date(now.getTime() + 24 * 3600 * 1000),
    })
    .returning();
  const [t] = await db.insert(s.terms).values({ userId: u.id, ...term }).returning();
  await db.insert(s.userSettings).values({ userId: u.id, currentTermId: t.id, digestEnabled: true, onboardedAt: new Date() });
  await db.insert(s.courses).values([
    { userId: u.id, code: "DEMO 101", name: "Introduction to Data Tools (sample)", color: "#3D6E9E", termId: t.id, isDemo: true, aliases: ["DEMO101_SAMPLE"], canvasCourseId: "9101" },
    { userId: u.id, code: "DEMO 202", name: "Applied Statistics (sample)", color: "#B4552D", termId: t.id, isDemo: true, aliases: ["DEMO202_SAMPLE"], canvasCourseId: "9202" },
  ]);
  await seedDemo(db, u, term, t.id);
  return u;
}

async function seedDemo(db: DB, u: s.User, term: ReturnType<typeof demoTerm>, termId: string) {
  const now = new Date();
  const local = DateTime.fromJSDate(now, { zone: DEMO_TZ });
  // 1. Canvas feed sample → real ICS parser → engine.
  const ics = parseIcs(sampleCanvasIcs(term, now), { timezone: DEMO_TZ, now });
  await ingestCandidates(db, u.id, ics.candidates, { notify: false });
  // 2. Gradescope saved page sample → merges with the Canvas items, adds late dates & status.
  const gs = parseGradescopeHtml(sampleGradescopeHtml(term), { timezone: DEMO_TZ });
  await ingestCandidates(db, u.id, gs.candidates, { notify: false });
  // 3. Instructor extension email → deadline change with history (quoted old date ignored).
  const email = await parseRawEmail(sampleExtensionEml(term, now));
  const ex = extractFromEmail(email, { sourceType: "email_file", messageKey: "eml:sample-extension", timezone: DEMO_TZ, term });
  await ingestCandidates(db, u.id, ex.candidates, { notify: true });
  // 4. Syllabus PDF sample → left in Import Review so the visitor can try the review flow.
  const pdf = await readPdf(await renderSyllabusPdf(sampleSyllabus(term)));
  const syl = extractSyllabus(pdf.blocks, { reference: DateTime.fromISO(term.startDate, { zone: DEMO_TZ }), timezone: DEMO_TZ, term, sourceType: "syllabus_pdf", fileLabel: "SAMPLE-demo101-syllabus.pdf" });
  await createBatch(db, u.id, { sourceType: "syllabus_pdf", label: "Syllabus: SAMPLE-demo101-syllabus.pdf", fileName: "SAMPLE-demo101-syllabus.pdf", referenceDate: new Date(term.startDate), termId, meta: { kind: "syllabus", pages: pdf.pages, demo: true, warnings: syl.warnings }, candidates: syl.candidates });
  // 5. A few manual tasks: one completed, one overdue.
  const manual = [
    { title: "Reading: Chapter 4 (sample)", type: "reading", dueAt: local.minus({ days: 2 }).set({ hour: 23, minute: 59 }).toJSDate(), status: "open" },
    { title: "Lab 1: Setup (sample)", type: "lab", dueAt: local.minus({ days: 6 }).set({ hour: 17, minute: 0 }).toJSDate(), status: "done" },
  ];
  const [c202] = await db.select().from(s.courses).where(eq(s.courses.userId, u.id));
  for (const m of manual) {
    const [t] = await db
      .insert(s.tasks)
      .values({ userId: u.id, courseId: c202?.id ?? null, title: m.title, normalizedTitle: m.title.toLowerCase(), type: m.type, dueAt: m.dueAt, timezone: DEMO_TZ, dateStatus: "confirmed", status: m.status, completedAt: m.status === "done" ? now : null, isDemo: true })
      .returning();
    await db.insert(s.taskSources).values({ userId: u.id, taskId: t.id, sourceType: "demo", externalId: `demo:${t.id}`, sourceLabel: "Demo sample", evidence: "Sample task created for the demo", observedTitle: t.title, observedDueAt: t.dueAt });
  }
  // 6. Example in-app notifications (real records, rendered by the real notification center).
  await queueNotification(db, u.id, { kind: "test", title: "Welcome to the Due Reminder demo", body: "Everything here is sample data parsed by the real engine. Try importing the sample files on the Import page, or mark tasks done.", url: "/dashboard", dedupeKey: "demo:welcome" });
  void blocksFromPlainText;
}
