/**
 * Canvas REST API adapter (any Canvas instance).
 * Auth: OAuth2 via a developer key the institution issues (read-only scopes, minimal mode). Access
 * tokens students generated themselves are no longer accepted for new connections; older ones keep
 * syncing until disconnected. Docs: developerdocs.instructure.com/services/canvas
 */
import { DateTime } from "luxon";
import { blocksFromPlainText, detectIntent, extractDeadlines } from "../core/extract";
import { inferType, readCalendarEntry } from "../core/normalize";
import type { AdapterResult, Candidate, SubmissionStatus, TaskType, TermInfo } from "../core/types";
import { safeFetch } from "../security/safe-fetch";
import { htmlToBlocks, htmlToText } from "./html";

export class CanvasAuthError extends Error {
  constructor(m: string) {
    super(m);
    this.name = "CanvasAuthError";
  }
}
export class CanvasApiError extends Error {
  constructor(
    m: string,
    public status?: number,
  ) {
    super(m);
    this.name = "CanvasApiError";
  }
}

export interface CanvasClientOptions {
  baseUrl: string;
  getAccessToken: () => Promise<string>;
  /** Called on 401 for OAuth integrations; return a fresh token or throw. */
  onUnauthorized?: () => Promise<string | null>;
  allowPrivateForTests?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

export function normalizeCanvasBaseUrl(raw: string): string {
  const u = new URL(raw.trim().startsWith("http") ? raw.trim() : `https://${raw.trim()}`);
  if (u.protocol !== "https:" && process.env.NODE_ENV !== "test") throw new Error("Canvas URL must use https.");
  return `${u.protocol}//${u.host}`;
}

function parseLinkHeader(h: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  for (const part of h.split(",")) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="?([a-z]+)"?/i);
    if (m) out[m[2].toLowerCase()] = m[1];
  }
  return out;
}

export class CanvasClient {
  private sleep: (ms: number) => Promise<void>;
  public requests = 0;
  constructor(private opts: CanvasClientOptions) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async raw(url: string, attempt = 0, retriedAuth = false): Promise<{ json: unknown; headers: Record<string, string> }> {
    const token = await this.opts.getAccessToken();
    this.requests++;
    const res = await safeFetch(url, {
      timeoutMs: 20_000,
      maxBytes: 10 * 1024 * 1024,
      acceptAnyStatus: true,
      headers: { authorization: `Bearer ${token}`, accept: "application/json+canvas-string-ids, application/json" },
      allowPrivateForTests: this.opts.allowPrivateForTests,
    });
    const text = res.text();
    if (res.status === 401) {
      if (!retriedAuth && this.opts.onUnauthorized) {
        const fresh = await this.opts.onUnauthorized();
        if (fresh) return this.raw(url, attempt, true);
      }
      throw new CanvasAuthError(res.headers["www-authenticate"] ? "Canvas token is invalid or expired." : "Canvas returned 401 Unauthorized.");
    }
    const throttled = res.status === 429 || (res.status === 403 && /rate limit exceeded/i.test(text));
    if (throttled) {
      if (attempt >= 3) throw new CanvasApiError("Canvas rate limit exceeded; will retry on the next sync.", res.status);
      await this.sleep(1000 * 2 ** attempt);
      return this.raw(url, attempt + 1, retriedAuth);
    }
    if (res.status === 403) throw new CanvasApiError("Canvas denied access to this resource (403).", 403);
    if (res.status === 404) throw new CanvasApiError("Not found (404).", 404);
    if (res.status >= 500) {
      if (attempt >= 2) throw new CanvasApiError(`Canvas server error (${res.status}).`, res.status);
      await this.sleep(1500 * (attempt + 1));
      return this.raw(url, attempt + 1, retriedAuth);
    }
    if (res.status >= 400) throw new CanvasApiError(`Canvas error ${res.status}.`, res.status);
    // Be polite: back off when the leaky bucket runs low.
    const remaining = Number(res.headers["x-rate-limit-remaining"]);
    if (Number.isFinite(remaining) && remaining < 100) await this.sleep(1000);
    let json: unknown;
    try {
      json = JSON.parse(text.replace(/^while\(1\);/, ""));
    } catch {
      throw new CanvasApiError("Canvas returned a non-JSON response.");
    }
    return { json, headers: res.headers };
  }

  url(path: string, params: Record<string, string | string[] | number | undefined> = {}): string {
    const u = new URL(path, this.opts.baseUrl);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, x));
      else u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async get<T>(path: string, params: Record<string, string | string[] | number | undefined> = {}): Promise<T> {
    return (await this.raw(this.url(path, params))).json as T;
  }

  /** Follow Link rel="next" pages (bounded). */
  async getAll<T>(path: string, params: Record<string, string | string[] | number | undefined> = {}, maxPages = 20): Promise<T[]> {
    const out: T[] = [];
    let next: string | undefined = this.url(path, { per_page: 100, ...params });
    for (let page = 0; next && page < maxPages; page++) {
      const { json, headers } = await this.raw(next);
      if (Array.isArray(json)) out.push(...(json as T[]));
      const links = parseLinkHeader(headers["link"]);
      next = links.next && new URL(links.next).origin === new URL(this.opts.baseUrl).origin ? links.next : undefined;
    }
    return out;
  }
}

// ── Canvas object shapes (subset of documented fields) ──
interface CanvasCourse {
  id: string;
  name: string;
  course_code: string;
  syllabus_body?: string | null;
  term?: { name?: string } | null;
  access_restricted_by_date?: boolean;
}
interface CanvasSubmission {
  workflow_state?: string;
  submitted_at?: string | null;
  late?: boolean;
  missing?: boolean;
  excused?: boolean | null;
}
// Missing fields in a partial response do not withdraw a previously observed late window.
function canvasLateDeadline(due: string | null | undefined, lock: string | null | undefined) {
  if (due === undefined || lock === undefined) return undefined;
  return lock && due && Date.parse(lock) > Date.parse(due) ? lock : null;
}

interface CanvasAssignment {
  id: string;
  name: string;
  description?: string | null;
  due_at: string | null;
  lock_at: string | null;
  unlock_at: string | null;
  html_url: string;
  updated_at?: string;
  published?: boolean;
  submission_types?: string[];
  is_quiz_assignment?: boolean;
  quiz_id?: string;
  external_tool_tag_attributes?: { url?: string } | null;
  submission?: CanvasSubmission;
}
interface CanvasQuiz {
  id: string;
  title: string;
  due_at: string | null;
  lock_at: string | null;
  unlock_at: string | null;
  html_url: string;
  assignment_id?: string | null;
  published?: boolean;
}
interface CanvasEvent {
  id: string;
  title: string;
  start_at: string | null;
  end_at: string | null;
  all_day?: boolean;
  all_day_date?: string | null;
  html_url: string;
  context_code: string;
  description?: string | null;
  updated_at?: string;
}
interface CanvasAnnouncement {
  id: string;
  title: string;
  message: string;
  posted_at: string;
  html_url: string;
  context_code: string;
}

export function submissionStatusOf(a: CanvasAssignment): SubmissionStatus {
  const s = a.submission;
  if (!s) return "unknown";
  if (s.excused) return "excused";
  if (s.workflow_state === "graded" && s.submitted_at) return "graded";
  if (s.workflow_state === "submitted" || s.workflow_state === "pending_review" || s.submitted_at) return s.late ? "late" : "submitted";
  if (s.missing) return "missing";
  if ((a.submission_types ?? []).some((t) => t === "none" || t === "on_paper" || t === "not_graded")) return "unknown";
  return "not_submitted";
}

function strip(html: string | null | undefined, n = 800): string | null {
  if (!html) return null;
  const t = htmlToText(html).slice(0, n);
  return t || null;
}

const ACADEMIC_EVENT = /\b(exam|midterm|final|quiz|test|due|deadline|presentation|project|paper|lab|homework|assignment|proposal|milestone)\b/i;

export interface CanvasSyncOptions {
  timezone: string;
  now?: Date;
  term?: TermInfo | null;
  includeAnnouncements?: boolean;
  includeSyllabus?: boolean;
  /**
   * Institutional OAuth: read only what CANVAS_OAUTH_SCOPES allows. No submission objects (they carry
   * scores and grades): submission status comes from the planner's yes/no flags instead. No
   * announcements or syllabus bodies.
   */
  minimal?: boolean;
}

interface CanvasPlannerItem {
  plannable_type?: string;
  plannable_id?: string | number;
  plannable?: { assignment_id?: string | number | null } | null;
  submissions?: false | { submitted?: boolean; excused?: boolean; graded?: boolean; late?: boolean; missing?: boolean };
}

/** Submission status from the planner's flags; never reads a score or grade. */
export function plannerStatusOf(s: CanvasPlannerItem["submissions"]): SubmissionStatus {
  if (!s) return "unknown";
  if (s.excused) return "excused";
  if (s.submitted && s.graded) return "graded";
  if (s.submitted) return s.late ? "late" : "submitted";
  if (s.missing) return "missing";
  return "not_submitted";
}

export async function syncCanvasApi(client: CanvasClient, baseUrl: string, opts: CanvasSyncOptions): Promise<AdapterResult & { profile: { name?: string } }> {
  const host = new URL(baseUrl).host;
  const now = DateTime.fromJSDate(opts.now ?? new Date());
  const warnings: string[] = [];
  const candidates: Candidate[] = [];
  const profile = await client.get<{ id: string; name?: string }>("/api/v1/users/self");
  const minimal = opts.minimal === true;
  const coursesList = (await client.getAll<CanvasCourse>("/api/v1/courses", { enrollment_state: "active", "include[]": minimal ? ["term"] : ["term", "syllabus_body"] })).filter(
    (c) => c && c.id && !c.access_restricted_by_date,
  );
  let partial = false;
  // Minimal mode: the student's own submission flags, keyed by assignment id.
  const plannerStatus = new Map<string, SubmissionStatus>();
  if (minimal && coursesList.length) {
    const contexts = coursesList.map((c) => `course_${c.id}`);
    for (let i = 0; i < contexts.length; i += 10) {
      try {
        const items = await client.getAll<CanvasPlannerItem>("/api/v1/planner/items", {
          "context_codes[]": contexts.slice(i, i + 10),
          start_date: now.minus({ days: 120 }).toISODate()!,
          end_date: now.plus({ days: 240 }).toISODate()!,
        });
        for (const it of items) {
          const assignmentId = it.plannable_type === "assignment" ? it.plannable_id : it.plannable?.assignment_id;
          if (assignmentId != null) plannerStatus.set(String(assignmentId), plannerStatusOf(it.submissions));
        }
      } catch (e) {
        if (e instanceof CanvasAuthError) throw e;
        // Statuses stay "unknown"; deadlines still sync.
        warnings.push(`Submission status: ${(e as Error).message}`);
      }
    }
  }

  for (const course of coursesList) {
    const courseHint = { code: course.course_code, name: course.name, canvasCourseId: String(course.id), aliases: [course.course_code, course.name].filter(Boolean) };
    try {
      const assignments = await client.getAll<CanvasAssignment>(`/api/v1/courses/${course.id}/assignments`, minimal ? { order_by: "due_at" } : { "include[]": ["submission"], order_by: "due_at" });
      const quizAssignmentIds = new Set<string>();
      for (const a of assignments) {
        if (a.published === false) continue;
        const types = a.submission_types ?? [];
        const extUrl = a.external_tool_tag_attributes?.url ?? "";
        const gradescope = /gradescope\.com/i.test(extUrl);
        const isQuiz = a.is_quiz_assignment || types.includes("online_quiz") || /quiz-lti|quizzes\.next/i.test(extUrl);
        if (a.quiz_id) quizAssignmentIds.add(String(a.id));
        const inferred: TaskType = inferType(a.name);
        // Undated items with no deliverable-like name ("Roll Call Attendance") are not deadlines.
        if (!a.due_at && inferred === "other" && !isQuiz) continue;
        const type: TaskType = inferred === "other" ? (isQuiz ? "quiz" : "assignment") : inferred;
        const lockAfterDue = canvasLateDeadline(a.due_at, a.lock_at);
        const crossKeys = [`canvas:${host}:assignment:${a.id}`];
        const gsId = extUrl.match(/gradescope\.com\/courses\/\d+\/assignments\/(\d+)/)?.[1];
        if (gsId) crossKeys.push(`gradescope:assignment:${gsId}`);
        candidates.push({
          sourceType: "canvas_api",
          externalId: `assignment:${a.id}`,
          crossKeys,
          course: courseHint,
          title: a.name,
          type,
          description: strip(a.description),
          dueAt: a.due_at,
          lateDueAt: lockAfterDue,
          releaseAt: a.unlock_at,
          allDay: false,
          timezone: opts.timezone,
          dateStatus: a.due_at ? "confirmed" : "tbd",
          dateText: a.due_at ? null : "No due date in Canvas",
          url: a.html_url,
          submissionStatus: minimal ? (plannerStatus.get(String(a.id)) ?? "unknown") : submissionStatusOf(a),
          evidence: `Canvas assignment “${a.name}” — due_at ${a.due_at ?? "none"}${lockAfterDue ? `, available until ${lockAfterDue}` : ""}${gradescope ? " (submitted via Gradescope)" : ""}`,
          evidenceLocation: { canvasCourseId: course.id, assignmentId: a.id },
          evidenceAt: a.updated_at ?? null,
          sourceUrl: a.html_url,
          sourceLabel: gradescope ? "Canvas API (Gradescope-linked)" : "Canvas API",
          confidence: 0.98,
          extractor: "structured",
        });
      }
      try {
        const quizzes = await client.getAll<CanvasQuiz>(`/api/v1/courses/${course.id}/quizzes`);
        for (const q of quizzes) {
          if (q.published === false) continue;
          if (q.assignment_id && quizAssignmentIds.has(String(q.assignment_id))) continue;
          if (q.assignment_id && assignments.some((a) => String(a.id) === String(q.assignment_id))) continue;
          candidates.push({
            sourceType: "canvas_api",
            externalId: `quiz:${q.id}`,
            crossKeys: q.assignment_id ? [`canvas:${host}:assignment:${q.assignment_id}`] : [],
            course: courseHint,
            title: q.title,
            type: "quiz",
            dueAt: q.due_at,
            lateDueAt: canvasLateDeadline(q.due_at, q.lock_at),
            releaseAt: q.unlock_at,
            timezone: opts.timezone,
            dateStatus: q.due_at ? "confirmed" : "tbd",
            url: q.html_url,
            evidence: `Canvas quiz “${q.title}” — due_at ${q.due_at ?? "none"}`,
            evidenceLocation: { canvasCourseId: course.id, quizId: q.id },
            sourceUrl: q.html_url,
            sourceLabel: "Canvas API",
            confidence: 0.97,
            extractor: "structured",
          });
        }
      } catch (e) {
        // Quizzes tab may be disabled for students in some courses.
        if (!(e instanceof CanvasApiError && (e.status === 403 || e.status === 404))) throw e;
      }
    } catch (e) {
      if (e instanceof CanvasAuthError) throw e;
      partial = true;
      warnings.push(`${course.course_code}: ${(e as Error).message}`);
    }
  }

  // Calendar events (exams etc.) — up to 10 context codes per request.
  const codes = coursesList.map((c) => `course_${c.id}`);
  for (let i = 0; i < codes.length; i += 10) {
    try {
      const events = await client.getAll<CanvasEvent>("/api/v1/calendar_events", {
        type: "event",
        "context_codes[]": codes.slice(i, i + 10),
        start_date: now.minus({ days: 30 }).toISODate()!,
        end_date: now.plus({ days: 200 }).toISODate()!,
      });
      for (const ev of events) {
        if (!ev.start_at || !ACADEMIC_EVENT.test(ev.title)) continue;
        const course = coursesList.find((c) => `course_${c.id}` === ev.context_code);
        const { type, deadline } = readCalendarEntry(ev.title, !!ev.end_at && Date.parse(ev.end_at) > Date.parse(ev.start_at));
        const allDay = !!ev.all_day && !!ev.all_day_date;
        // An all-day entry's stored clock time is a placeholder: only its day is stated.
        const day = allDay ? DateTime.fromISO(ev.all_day_date!, { zone: opts.timezone }) : null;
        const exam = !deadline && ["exam", "midterm", "final", "quiz"].includes(type);
        const at = day?.isValid ? (exam ? day.startOf("day") : day.endOf("day").startOf("minute")).toUTC().toISO({ suppressMilliseconds: true })! : ev.start_at;
        const endAt = !allDay && !deadline && ev.end_at && Date.parse(ev.end_at) > Date.parse(ev.start_at) ? ev.end_at : null;
        candidates.push({
          sourceType: "canvas_api",
          externalId: `event:${ev.id}`,
          crossKeys: [],
          course: course ? { code: course.course_code, name: course.name, canvasCourseId: String(course.id) } : undefined,
          title: ev.title,
          type,
          startAt: deadline ? null : at,
          endAt,
          dueAt: at,
          allDay,
          timezone: opts.timezone,
          dateStatus: "confirmed",
          url: ev.html_url,
          evidence: `Canvas calendar event “${ev.title}” ${ev.start_at}–${ev.end_at ?? ""}`,
          evidenceLocation: { eventId: ev.id, endAt },
          evidenceAt: ev.updated_at ?? null,
          sourceUrl: ev.html_url,
          sourceLabel: "Canvas API",
          confidence: 0.92,
          extractor: "structured",
        });
      }
    } catch (e) {
      if (e instanceof CanvasAuthError) throw e;
      partial = true;
      warnings.push(`Calendar events: ${(e as Error).message}`);
    }
  }

  const structuredIds = candidates.map((c) => c.externalId);

  // Announcements → deadline/change mentions (unstructured, lower confidence → review queue).
  if (!minimal && opts.includeAnnouncements !== false && codes.length) {
    for (let i = 0; i < codes.length; i += 10) {
      try {
        const anns = await client.getAll<CanvasAnnouncement>("/api/v1/announcements", {
          "context_codes[]": codes.slice(i, i + 10),
          start_date: now.minus({ days: 45 }).toISODate()!,
          end_date: now.plus({ days: 1 }).toISODate()!,
        }, 3);
        for (const a of anns) {
          const course = coursesList.find((c) => `course_${c.id}` === a.context_code);
          const text = `${a.title}\n${htmlToText(a.message)}`;
          const intent = detectIntent(text);
          const ref = DateTime.fromISO(a.posted_at, { zone: opts.timezone });
          const ex = extractDeadlines(blocksFromPlainText(text), {
            reference: ref.isValid ? ref : now.setZone(opts.timezone),
            timezone: opts.timezone,
            term: opts.term,
            sourceType: "canvas_api",
            externalIdPrefix: `announcement:${a.id}`,
            course: course ? { code: course.course_code, name: course.name, canvasCourseId: String(course.id) } : undefined,
            sourceUrl: a.html_url,
            sourceLabel: `Canvas announcement: ${a.title}`,
            evidenceAt: a.posted_at,
            mode: "message",
            intent,
          });
          for (const c of ex.candidates) candidates.push({ ...c, confidence: Math.min(c.confidence, 0.75), url: null });
        }
      } catch (e) {
        if (e instanceof CanvasAuthError) throw e;
        warnings.push(`Announcements: ${(e as Error).message}`);
      }
    }
  }

  // Syllabus page → always goes to Import Review (confidence capped below auto-import).
  if (!minimal && opts.includeSyllabus !== false) {
    for (const course of coursesList) {
      if (!course.syllabus_body) continue;
      const { blocks } = htmlToBlocks(course.syllabus_body);
      const ex = extractDeadlines(blocks, {
        reference: now.setZone(opts.timezone),
        timezone: opts.timezone,
        term: opts.term,
        sourceType: "canvas_api",
        externalIdPrefix: `syllabus:${course.id}`,
        course: { code: course.course_code, name: course.name, canvasCourseId: String(course.id) },
        sourceUrl: `${baseUrl}/courses/${course.id}/assignments/syllabus`,
        sourceLabel: `Canvas syllabus: ${course.course_code}`,
        mode: "document",
      });
      for (const c of ex.candidates) candidates.push({ ...c, confidence: Math.min(c.confidence, 0.6) });
    }
  }

  return {
    candidates,
    snapshotIds: partial ? undefined : structuredIds,
    warnings,
    meta: { courses: coursesList.length, requests: client.requests, partial },
    profile: { name: profile.name },
  };
}

// ── OAuth2 (requires a developer key issued by the institution's Canvas administrators) ──
export interface CanvasOAuthConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** The school's name, as students know it. */
  name?: string;
  /** Send the scope list (for keys with "Enforce Scopes" on). Default true. */
  scopes?: boolean;
}

/**
 * Every Canvas endpoint the OAuth connection reads, all GET. No grades, submissions content,
 * conversations, rosters, enrollments of others, or write access. Keys with enforced scopes need
 * exactly these, plus "Allow Include Parameters" (for include[]=term).
 */
export const CANVAS_OAUTH_SCOPES = [
  "url:GET|/api/v1/users/:id",
  "url:GET|/api/v1/courses",
  "url:GET|/api/v1/courses/:course_id/assignments",
  "url:GET|/api/v1/courses/:course_id/quizzes",
  "url:GET|/api/v1/calendar_events",
  "url:GET|/api/v1/planner/items",
];

/**
 * CANVAS_OAUTH_CONFIG='[{"baseUrl":"https://canvas.ucsd.edu","name":"UC San Diego","clientId":"…","clientSecret":"…"}]'.
 * Empty until an institution issues a key: Canvas sign-in stays hidden until then.
 */
export function canvasOAuthConfigs(): CanvasOAuthConfig[] {
  const raw = process.env.CANVAS_OAUTH_CONFIG;
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as CanvasOAuthConfig[];
    return arr.filter((c) => c.baseUrl && c.clientId && c.clientSecret).map((c) => ({ ...c, baseUrl: normalizeCanvasBaseUrl(c.baseUrl) }));
  } catch {
    return [];
  }
}

export function canvasAuthorizeUrl(cfg: CanvasOAuthConfig, redirectUri: string, state: string): string {
  const u = new URL("/login/oauth2/auth", cfg.baseUrl);
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  if (cfg.scopes !== false) u.searchParams.set("scope", CANVAS_OAUTH_SCOPES.join(" "));
  return u.toString();
}

/** Ends the grant on Canvas (DELETE /login/oauth2/token). Best effort; returns whether Canvas accepted it. */
export async function canvasRevoke(cfg: CanvasOAuthConfig, accessToken: string): Promise<boolean> {
  try {
    const res = await safeFetch(new URL("/login/oauth2/token", cfg.baseUrl).toString(), {
      method: "DELETE",
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      acceptAnyStatus: true,
      timeoutMs: 10_000,
    });
    return res.status < 400;
  } catch {
    return false;
  }
}

export interface CanvasOAuthTokens {
  mode: "oauth";
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

export async function canvasExchangeCode(cfg: CanvasOAuthConfig, code: string, redirectUri: string): Promise<CanvasOAuthTokens> {
  return canvasTokenRequest(cfg, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
}

export async function canvasRefresh(cfg: CanvasOAuthConfig, refreshToken: string): Promise<CanvasOAuthTokens> {
  const t = await canvasTokenRequest(cfg, { grant_type: "refresh_token", refresh_token: refreshToken });
  return { ...t, refreshToken: t.refreshToken ?? refreshToken }; // Canvas reuses the refresh token
}

async function canvasTokenRequest(cfg: CanvasOAuthConfig, params: Record<string, string>): Promise<CanvasOAuthTokens> {
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }).toString();
  const res = await safeFetch(new URL("/login/oauth2/token", cfg.baseUrl).toString(), {
    method: "POST",
    body,
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    acceptAnyStatus: true,
  });
  const json = JSON.parse(res.text() || "{}") as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (res.status >= 400 || !json.access_token) throw new CanvasAuthError(`Canvas OAuth failed: ${json.error ?? res.status}`);
  return { mode: "oauth", accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : undefined };
}
