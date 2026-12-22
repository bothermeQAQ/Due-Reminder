/**
 * Experimental Canvas evidence adapter. Never called by chat admission or used to grant access.
 *
 * Off unless the operator lists the school's Canvas host in CHAT_CANVAS_AUTO_VERIFY_HOSTS *and* the
 * school issued an OAuth developer key (CANVAS_OAUTH_CONFIG). Only then does the server ask Canvas,
 * with the student's own grant, who the student is and which courses they take, and only an active
 * Student enrollment in one of the room's Canvas course ids that hasn't ended passes. Teachers, TAs,
 * observers, designers, invited, inactive, completed and unpublished enrollments don't. Nothing the
 * app sends is trusted, and every other outcome falls back to a person reviewing the request.
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { integrations, type ChatInstitution, type ChatRoom, type User } from "../db/schema";
import { CanvasClient, canvasOAuthConfigs, type CanvasOAuthTokens } from "../adapters/canvas-api";
import { decryptJson } from "../security/crypto";

export interface CanvasEnrollmentFact {
  type?: string;
  role?: string;
  enrollment_state?: string;
  user_id?: string | number;
}

export interface CanvasCourseFact {
  id: string | number;
  workflow_state?: string;
  end_at?: string | null;
  access_restricted_by_date?: boolean;
  term?: { end_at?: string | null } | null;
  enrollments?: CanvasEnrollmentFact[];
}

export type CanvasDecision = { ok: true; courseId: string } | { ok: false; reason: string };

const STUDENT_TYPES = new Set(["student", "studentenrollment"]);

export function decideCanvasEnrollment(input: { room: Pick<ChatRoom, "canvasCourseIds">; canvasUserId: string | null; courses: CanvasCourseFact[]; now: Date }): CanvasDecision {
  const ids = new Set(input.room.canvasCourseIds.map(String));
  if (!ids.size) return { ok: false, reason: "The chat has no Canvas course ids." };
  if (!input.canvasUserId) return { ok: false, reason: "Canvas didn’t confirm who the student is." };
  const matches = input.courses.filter((c) => ids.has(String(c.id)));
  if (!matches.length) return { ok: false, reason: "No enrollment in this course’s Canvas sites." };
  let reason = "No active Student enrollment.";
  for (const c of matches) {
    if (c.access_restricted_by_date || c.workflow_state !== "available") {
      reason = "The Canvas course isn’t active.";
      continue;
    }
    if ([c.end_at, c.term?.end_at].some((end) => end != null && !(Date.parse(end) > input.now.getTime()))) {
      reason = "The Canvas course has ended.";
      continue;
    }
    const own = (c.enrollments ?? []).filter((e) => e.user_id != null && String(e.user_id) === input.canvasUserId);
    const student = own.find((e) => STUDENT_TYPES.has(String(e.type ?? "").toLowerCase()) && e.enrollment_state === "active");
    if (student) return { ok: true, courseId: String(c.id) };
  }
  return { ok: false, reason };
}

export function canvasCheckHosts(): Set<string> {
  return new Set(
    (process.env.CHAT_CANVAS_AUTO_VERIFY_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** The school authorised it and the server enabled it. False for every school by default. */
export function canvasCheckEnabled(institution: Pick<ChatInstitution, "canvasHost" | "status">): boolean {
  const host = institution.canvasHost?.trim().toLowerCase();
  if (!host || institution.status !== "active" || !canvasCheckHosts().has(host)) return false;
  return canvasOAuthConfigs().some((c) => new URL(c.baseUrl).host === host);
}

export interface AutoCheck {
  ok: boolean;
  detail: string;
}

/** Null when the check is off for this school: the request waits for a person, as always. */
export async function canvasEnrollmentCheck(db: DB, user: User, room: ChatRoom, institution: ChatInstitution, deps: { client?: (baseUrl: string, token: string) => Pick<CanvasClient, "get" | "getAll"> } = {}): Promise<AutoCheck | null> {
  if (room.section || !canvasCheckEnabled(institution)) return null;
  const host = institution.canvasHost!.trim().toLowerCase();
  const rows = await db.select().from(integrations).where(and(eq(integrations.userId, user.id), eq(integrations.kind, "canvas_api")));
  const integ = rows.find((r) => {
    try {
      return new URL(String(r.config.baseUrl)).host === host;
    } catch {
      return false;
    }
  });
  if (!integ) return { ok: false, detail: "Canvas isn’t connected." };
  const secret = decryptJson<CanvasOAuthTokens | { mode: "token" }>(integ.secretEnc);
  // Only an institutional OAuth grant counts; a pasted token or calendar feed proves nothing here.
  if (!secret || secret.mode !== "oauth" || !secret.accessToken) return { ok: false, detail: "Canvas isn’t connected through the school." };
  if (secret.expiresAt && secret.expiresAt < Date.now() + 60_000) return { ok: false, detail: "The Canvas connection needs to be renewed." };
  const baseUrl = `https://${host}`;
  const client = deps.client?.(baseUrl, secret.accessToken) ?? new CanvasClient({ baseUrl, getAccessToken: async () => secret.accessToken });
  try {
    const self = await client.get<{ id?: string | number }>("/api/v1/users/self");
    const courses = await client.getAll<CanvasCourseFact>("/api/v1/courses", { enrollment_type: "student", enrollment_state: "active", "include[]": ["term"] }, 10);
    const decision = decideCanvasEnrollment({ room, canvasUserId: self?.id !== undefined ? String(self.id) : null, courses, now: new Date() });
    return decision.ok ? { ok: true, detail: `Active Student enrollment in Canvas course ${decision.courseId}.` } : { ok: false, detail: decision.reason };
  } catch {
    return { ok: false, detail: "Canvas didn’t answer." };
  }
}
