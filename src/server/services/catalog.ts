/** Integrations page model: every data source with its *real* status and available methods. */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { importBatches, taskSources, type User } from "../db/schema";
import { canvasOAuthConfigs } from "../adapters/canvas-api";
import { googleOAuthConfig } from "../adapters/gmail";
import { findTesseract } from "../adapters/syllabus";
import { aiProviderStatus } from "../ai/extract-ai";
import { listIntegrations } from "./integrations";
import type { IntegrationCatalogDTO, IntegrationDTO, IntegrationStatus } from "@/lib/types";

const PRIORITY: IntegrationStatus[] = ["authorization_required", "error", "configuration_required", "syncing", "connected", "not_connected", "unsupported"];

function worst(list: IntegrationDTO[]): IntegrationStatus {
  if (!list.length) return "not_connected";
  return [...list].sort((a, b) => PRIORITY.indexOf(a.status) - PRIORITY.indexOf(b.status))[0].status;
}

export async function getCatalog(db: DB, user: User): Promise<IntegrationCatalogDTO[]> {
  const all = await listIntegrations(db, user.id);
  const canvas = all.filter((i) => i.kind === "canvas_ics" || i.kind === "canvas_api");
  const gmail = all.filter((i) => i.kind === "gmail");
  const web = all.filter((i) => i.kind === "web" && !i.config.sheet);
  const sheets = all.filter((i) => i.kind === "web" && !!i.config.sheet);
  const counts = await db
    .select({ t: taskSources.sourceType, n: sql<number>`count(distinct ${taskSources.taskId})::int` })
    .from(taskSources)
    .where(and(eq(taskSources.userId, user.id), inArray(taskSources.sourceType, ["gradescope_import", "gradescope_email", "syllabus_pdf", "syllabus_text", "email_file", "email_text"])))
    .groupBy(taskSources.sourceType);
  const n = (t: string) => Number(counts.find((c) => c.t === t)?.n ?? 0);
  const imports = await db
    .select({ t: importBatches.sourceType, n: sql<number>`count(*)::int` })
    .from(importBatches)
    .where(and(eq(importBatches.userId, user.id), eq(importBatches.status, "committed")))
    .groupBy(importBatches.sourceType);
  const imp = (t: string) => Number(imports.find((c) => c.t === t)?.n ?? 0);
  const gmailCfg = googleOAuthConfig();
  const oauthCanvas = canvasOAuthConfigs();
  const ocr = await findTesseract();
  const ai = aiProviderStatus();
  const demo = user.isDemo;

  return [
    {
      kind: "canvas",
      name: "Canvas",
      summary: "Assignments, quizzes and exam events from any Canvas school.",
      status: worst(canvas),
      statusDetail: canvas.length ? `${canvas.length} connection${canvas.length > 1 ? "s" : ""}` : "Paste your Calendar Feed URL to start (no school approval needed).",
      methods: [
        { id: "canvas_ics", name: "Calendar Feed URL (recommended)", description: "Canvas → Calendar → Calendar Feed. Private link; stored encrypted. Syncs automatically.", available: !demo, unavailableReason: demo ? "The sample workspace can't connect real accounts. Try importing the sample calendar file instead." : undefined, verification: "Implemented · Integration tested · live feed needs your URL" },
        { id: "canvas_ics_upload", name: "Upload .ics file", description: "One-time import of a downloaded calendar file (any calendar app).", available: true, verification: "Implemented · Unit tested" },
        { id: "canvas_token", name: "REST API with access token", description: "Adds submission status, late (\"until\") dates, announcements and syllabus. Only if your school lets students create tokens (Account → Settings → New Access Token).", available: !demo, unavailableReason: demo ? "Not available in the sample workspace." : undefined, verification: "Implemented · Integration tested (mock Canvas) · Awaiting credentials" },
        {
          id: "canvas_oauth",
          name: "Sign in with Canvas (OAuth2)",
          description: "Requires a developer key issued by your school's Canvas admins.",
          available: oauthCanvas.length > 0 && !demo,
          unavailableReason: oauthCanvas.length ? undefined : "Awaiting approval: no institution developer key configured (CANVAS_OAUTH_CONFIG).",
          verification: oauthCanvas.length ? "Implemented" : "Awaiting approval",
        },
      ],
      connections: canvas,
      notes: ["The feed covers 30 days back to a year ahead; items that age out are kept, items deleted in Canvas are flagged.", "Calendar events that aren't deadlines or exams (lectures, office hours) are skipped by default."],
    },
    {
      kind: "gradescope",
      name: "Gradescope",
      summary: "Gradescope has no official student API, so Due Reminder uses compliant indirect paths.",
      // There is no Gradescope connection to report: the direct API is unsupported; data arrives via imports.
      status: "unsupported",
      statusDetail: `Direct API unsupported · import your saved course page instead · ${n("gradescope_import")} task(s) from saved pages, ${n("gradescope_email")} from Gradescope emails.`,
      methods: [
        { id: "gs_direct", name: "Direct API / login", description: "Not offered by Gradescope for students; scraping with your password would violate the no-credentials rule and Gradescope's robots.txt.", available: false, unavailableReason: "Unsupported", verification: "Unsupported" },
        { id: "gs_page", name: "Import saved course page", description: "On your Gradescope course page press ⌘S / Ctrl+S (Webpage, HTML only) and upload it. Gives release, due, late due dates and submission status.", available: true, verification: "Implemented · Unit tested (structure from open-source parser; not yet checked against a live page)" },
        { id: "gs_text", name: "Paste the assignments table", description: "Select the table on the course page, copy, and paste.", available: true, verification: "Implemented · Unit tested" },
        { id: "gs_canvas", name: "Via Canvas", description: "Gradescope assignments linked in Canvas appear through the Canvas feed/API (flagged “Gradescope-linked” with the API).", available: true, verification: "Implemented" },
        { id: "gs_email", name: "Via Gmail", description: "Submission-receipt emails mark tasks as submitted.", available: !!gmailCfg, unavailableReason: gmailCfg ? undefined : "Needs Gmail to be configured.", verification: "Implemented · Unit tested (heuristic template)" },
      ],
      connections: [],
      notes: ["Never described as a Gradescope API integration — data comes from your own saved page, Canvas or emails."],
    },
    {
      kind: "gmail",
      name: "Gmail",
      summary: "Course announcements, extensions, Canvas/Gradescope/Campuswire notifications.",
      status: !gmailCfg && !gmail.length ? "configuration_required" : worst(gmail),
      statusDetail: !gmailCfg
        ? "Server admin must add Google OAuth credentials (GOOGLE_CLIENT_ID/SECRET). Meanwhile, upload .eml files or paste emails."
        : gmail.length
          ? `Read-only access to ${gmail[0].config.email ?? "your mailbox"} — only messages matching your filters are read.`
          : "Read-only (gmail.readonly). Only messages matching your senders/courses/labels/time range are fetched.",
      methods: [
        { id: "gmail_oauth", name: "Connect Gmail (OAuth 2.0)", description: "Google consent screen; you can revoke any time. In Google “Testing” mode the authorization expires after 7 days.", available: !!gmailCfg && !demo, unavailableReason: demo ? "Not available in the sample workspace." : gmailCfg ? undefined : "Configuration required (see docs/SETUP.md)", verification: gmailCfg ? "Implemented · Integration tested (mock Gmail API)" : "Implemented · Awaiting credentials" },
        { id: "eml_upload", name: "Upload .eml files", description: "Gmail → ⋮ → Download message. Parsed with the same engine.", available: true, verification: "Implemented · Unit tested with real-format .eml files" },
        { id: "email_paste", name: "Paste email text", description: "Include the Date: line so relative dates (\"next Friday\") resolve correctly.", available: true, verification: "Implemented · Unit tested" },
      ],
      connections: gmail,
      // Audit B3: Gmail sync never calls an AI provider, so no AI switch is offered for it.
      notes: ["Automatic Gmail sync parses messages locally. Manually uploaded or pasted emails may use AI when both extraction and email AI are enabled."],
    },
    {
      kind: "syllabus",
      name: "Syllabus PDF",
      summary: "Extract homework, exams, projects and schedules from syllabus PDFs or text.",
      status: "not_connected",
      statusDetail: `Import-only source · ${imp("syllabus_pdf") + imp("syllabus_text")} file(s) imported · OCR ${ocr ? "available" : "unavailable on this server"}${ai.enabled ? " · AI assist available (opt-in)" : ""}`,
      methods: [
        { id: "pdf_upload", name: "Upload PDF(s)", description: "Text PDFs and scanned PDFs (OCR). You review every item before it's imported.", available: true, verification: ocr ? "Implemented · Unit tested (text + OCR)" : "Implemented · OCR unavailable here" },
        { id: "syllabus_paste", name: "Paste syllabus text", description: "Copy from a course page or document.", available: true, verification: "Implemented · Unit tested" },
      ],
      connections: [],
      notes: ["Relative dates use the reference date you choose; “Week 5” uses your term calendar; unknown dates stay “TBD” instead of being guessed."],
    },
    {
      kind: "class_post", name: "Class announcements", summary: "Paste a course announcement with its posting date.",
      status: "not_connected", statusDetail: `${imp("class_post")} announcement imports`,
      methods: [
        { id: "class_post_paste", name: "Paste a post", description: "Ed Discussion, Piazza, Teams and other class forums.", verification: "Paste import", available: true },
        { id: "class_post_gmail", name: "Through Gmail", description: "Ed Discussion and Piazza notification emails are read with your other course mail. Found items always go to Review.", verification: "Rules unit tested · not yet checked against a real mailbox", available: true },
      ],
      connections: [], notes: [],
    },
    {
      kind: "spreadsheet", name: "Schedule spreadsheets", summary: "Link a shared Google Sheet, import a CSV or TSV schedule, or paste copied cells.",
      status: sheets.length ? worst(sheets) : "not_connected", statusDetail: `${imp("schedule_table")} schedule imports${sheets.length ? ` · ${sheets.length} linked sheet${sheets.length > 1 ? "s" : ""}` : ""}`,
      methods: [
        { id: "table_import", name: "Import a schedule", description: "Read title, due date, time and course columns.", verification: "CSV and pasted cells", available: true },
        { id: "sheet_link", name: "Link a sheet", description: "A Google Sheet shared as “Anyone with the link”, or a public CSV link, checked for edits like a course website.", verification: "Integration tested with a local CSV server · not yet checked against a live Google Sheet", available: true },
      ],
      connections: sheets, notes: [],
    },
    {
      kind: "web",
      name: "Course websites & GitHub",
      summary: "Public course pages and GitHub repositories (README, schedule, assignment pages).",
      status: worst(web),
      statusDetail: web.length ? `${web.length} source${web.length > 1 ? "s" : ""} monitored for changes` : "Add a public course website or GitHub repository URL.",
      methods: [{ id: "web_url", name: "Add URL", description: "First import goes to Import Review; later changes sync automatically. Only public pages; private/internal addresses are blocked.", available: true, verification: "Implemented · Integration tested · Live-verified on dsc-courses/dsc190-tools-2026-fa" }],
      connections: web,
      notes: [],
    },
  ];
}
