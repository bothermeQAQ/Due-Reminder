/** Settings, academic terms and courses. */
import { AI_NOTICE, EARLIER_AI_NOTICES, aiAllowed, aiAllowedForEmail, aiNeedsAnswer } from "../intelligence/consent";
import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { z } from "zod";
import type { DB } from "../db/client";
import { courses, integrations, pushSubscriptions, tasks, terms, userSettings, users, type User } from "../db/schema";
import { ApiError } from "../errors";
import { normalizeCourseCode } from "../core/normalize";
import { courseKey, lockCourseIdentity } from "../engine/courses";
import { TERM_PRESETS, schoolTermOn } from "../core/terms";
import { schoolById } from "../core/schools";
import { canvasOAuthConfigs } from "../adapters/canvas-api";
import { googleOAuthConfig } from "../adapters/gmail";
import { findTesseract } from "../adapters/syllabus";
import { semanticStatus } from "../intelligence";
import { emailConfigured, pushConfigured } from "../notifications/channels";
import { reminderRecipients } from "../notifications/recipients";
import type { CourseDTO, SettingsDTO, TermDTO } from "@/lib/types";
import { COURSE_COLORS } from "@/lib/course-colors";

export function schedulerMode(): string {
  if (process.env.ENABLE_INPROCESS_SCHEDULER === "true") return "in-process scheduler";
  if (process.env.CRON_SECRET) return "external cron (POST /api/cron/tick) or `npm run worker`";
  return "worker process (`npm run worker`)";
}

export async function getSettings(db: DB, userOrId: User | string): Promise<SettingsDTO> {
  const user = typeof userOrId === "string" ? (await db.select().from(users).where(eq(users.id, userOrId)))[0] : userOrId;
  if (!user) throw new ApiError(404, "User not found.");
  let [s] = await db.select().from(userSettings).where(eq(userSettings.userId, user.id));
  if (!s) [s] = await db.insert(userSettings).values({ userId: user.id }).returning();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id));
  const ai = semanticStatus();
  return {
    user: { id: user.id, email: user.email, name: user.name, timezone: user.timezone, isDemo: user.isDemo, demoExpiresAt: user.demoExpiresAt?.toISOString() ?? null },
    reminderOffsets: s.reminderOffsets,
    channels: s.channels,
    notificationEmail: s.notificationEmail,
    reminderEmails: emailConfigured() ? (await reminderRecipients(db, user.id)).addresses : [],
    digestEnabled: s.digestEnabled,
    digestHour: s.digestHour,
    overdueAlerts: s.overdueAlerts,
    changeAlerts: s.changeAlerts,
    newTaskAlerts: s.newTaskAlerts,
    syncIntervalMinutes: s.syncIntervalMinutes,
    autoImportThreshold: s.autoImportThreshold,
    // What counts now: a yes to an earlier notice reads as no answer, so every app asks again.
    aiDecisionAt: aiNeedsAnswer(s) ? null : s.aiDecisionAt?.toISOString() ?? null,
    allowAiProcessing: aiAllowed(s),
    allowAiForGmail: aiAllowedForEmail(s),
    currentTermId: s.currentTermId,
    school: s.school,
    schoolId: s.schoolId,
    canvasDomain: s.canvasDomain,
    onboardedAt: s.onboardedAt?.toISOString() ?? null,
    tourSeen: { web: !!s.tourWebSeenAt, ios: !!s.tourIosSeenAt },
    calendarFeedPath: s.calendarToken ? `/api/calendar/${s.calendarToken}` : null,
    capabilities: {
      emailConfigured: emailConfigured(),
      pushConfigured: pushConfigured(),
      vapidPublicKey: pushConfigured() ? process.env.VAPID_PUBLIC_KEY! : null,
      aiConfigured: ai.available,
      ocrAvailable: !!(await findTesseract()),
      gmailConfigured: !!googleOAuthConfig(),
      canvasOAuthInstances: canvasOAuthConfigs().map((c) => c.baseUrl),
      schedulerMode: schedulerMode(),
    },
    pushSubscriptions: Number(n),
  };
}

export const settingsPatchSchema = z.object({
  name: z.string().trim().max(100).nullable().optional(),
  timezone: z.string().max(64).optional(),
  reminderOffsets: z.array(z.number().int().min(5).max(60 * 24 * 30)).max(12).optional(),
  channels: z.object({ inApp: z.boolean(), email: z.boolean(), push: z.boolean() }).optional(),
  notificationEmail: z.string().email().max(200).nullable().optional(),
  digestEnabled: z.boolean().optional(),
  digestHour: z.number().int().min(0).max(23).optional(),
  overdueAlerts: z.boolean().optional(),
  changeAlerts: z.boolean().optional(),
  newTaskAlerts: z.boolean().optional(),
  syncIntervalMinutes: z.number().int().min(0).max(24 * 60).optional(),
  autoImportThreshold: z.number().min(0.5).max(1).optional(),
  /** The notice the student answered: the current one, or an earlier one an older app shows. */
  aiConsentNotice: z.enum([AI_NOTICE, ...EARLIER_AI_NOTICES]).optional(),
  allowAiProcessing: z.boolean().optional(),
  allowAiForGmail: z.boolean().optional(),
  currentTermId: z.string().uuid().nullable().optional(),
  school: z.string().trim().max(120).nullable().optional(),
  /** A school from the U.S. list (IPEDS id); also sets `school` to its name unless one is given. */
  schoolId: z.number().int().positive().nullable().optional(),
  /** A Canvas address such as "canvas.ucsd.edu" (a pasted https:// URL is reduced to its host). */
  canvasDomain: z.string().trim().max(200).nullable().optional(),
  /** true = mark onboarding finished (or skipped). */
  onboarded: z.boolean().optional(),
  /** The first-run tour ended or was skipped there. */
  tourSeen: z.enum(["web", "ios"]).optional(),
});

export async function updateSettings(db: DB, user: User, patch: z.infer<typeof settingsPatchSchema>) {
  if (user.isDemo && (patch.channels?.email || patch.notificationEmail)) throw new ApiError(403, "The sample workspace can't send email.", "demo_restricted");
  if (patch.channels?.email || patch.notificationEmail) {
    const { addresses, recipient, enabled } = await reminderRecipients(db, user.id);
    const next = patch.notificationEmail === undefined ? recipient : (patch.notificationEmail ?? user.email).toLowerCase();
    // A push-only change also carries the current email switch. Keep a disconnected inbox paused.
    if ((!enabled || patch.notificationEmail !== undefined) && (!next || !addresses.includes(next))) {
      throw new ApiError(400, "Choose a verified email in Settings.", "unverified_recipient");
    }
  }
  if (patch.timezone !== undefined) {
    if (!DateTime.now().setZone(patch.timezone).isValid) throw new ApiError(400, "Unknown timezone.");
    await db.update(users).set({ timezone: patch.timezone, updatedAt: new Date() }).where(eq(users.id, user.id));
  }
  if (patch.name !== undefined) await db.update(users).set({ name: patch.name }).where(eq(users.id, user.id));
  if (patch.currentTermId) {
    const [t] = await db.select({ id: terms.id }).from(terms).where(and(eq(terms.id, patch.currentTermId), eq(terms.userId, user.id)));
    if (!t) throw new ApiError(400, "Unknown term.");
  }
  if (patch.allowAiProcessing || patch.allowAiForGmail) {
    // A yes counts only to the current notice. An older app shows an earlier one: it is told to update.
    if (patch.aiConsentNotice && patch.aiConsentNotice !== AI_NOTICE) throw new ApiError(400, "Update Due Reminder to turn on AI.", "ai_notice_outdated");
    if (user.isDemo || patch.aiConsentNotice !== AI_NOTICE || !semanticStatus().available) throw new ApiError(400, "Open Privacy and data in the latest app to turn on AI.");
  }
  if (patch.allowAiForGmail && !(patch.allowAiProcessing ?? aiAllowed((await db.select().from(userSettings).where(eq(userSettings.userId, user.id)))[0]))) {
    throw new ApiError(400, "Turn on AI first.");
  }
  const { name: _n, timezone: _t, onboarded, tourSeen, schoolId, canvasDomain, aiConsentNotice, ...rest } = patch;
  void aiConsentNotice;
  void _n;
  void _t;
  const set: Partial<typeof userSettings.$inferInsert> = { ...rest };
  if (patch.allowAiProcessing !== undefined) {
    set.aiDecisionAt = new Date();
    set.aiNotice = patch.allowAiProcessing ? AI_NOTICE : (aiConsentNotice ?? AI_NOTICE);
  }
  if (patch.allowAiProcessing === false) set.allowAiForGmail = false;
  // Email permission given under an earlier notice is asked for again too, in Settings.
  if (patch.allowAiProcessing && patch.allowAiForGmail === undefined) {
    const [cur] = await db.select({ aiNotice: userSettings.aiNotice }).from(userSettings).where(eq(userSettings.userId, user.id));
    if (cur?.aiNotice !== AI_NOTICE) set.allowAiForGmail = false;
  }
  if (schoolId !== undefined) {
    const picked = schoolById(schoolId);
    if (schoolId !== null && !picked) throw new ApiError(400, "Unknown school.");
    set.schoolId = schoolId;
    if (patch.school === undefined) set.school = picked?.name ?? null;
  } else if (patch.school !== undefined) {
    // A name typed by hand no longer points at a school from the list.
    set.schoolId = null;
  }
  if (canvasDomain !== undefined) set.canvasDomain = canvasDomain === null || canvasDomain === "" ? null : canvasHost(canvasDomain);
  if (rest.reminderOffsets) set.reminderOffsets = [...new Set(rest.reminderOffsets)].sort((a, b) => b - a);
  if (onboarded !== undefined) set.onboardedAt = onboarded ? new Date() : null;
  if (tourSeen) set[tourSeen === "web" ? "tourWebSeenAt" : "tourIosSeenAt"] = new Date();
  if (Object.keys(set).length) {
    await db.update(userSettings).set({ ...set, updatedAt: new Date() }).where(eq(userSettings.userId, user.id));
  }
  // A school with a published calendar names the term the student is in, or the next one; they can change it.
  if (schoolId) await adoptSchoolTerm(db, user, set.school ?? null);
  // A new sync interval applies to already-scheduled syncs too (not only after their next run).
  if (patch.syncIntervalMinutes !== undefined) {
    const auto = and(eq(integrations.userId, user.id), eq(integrations.autoSync, true), sql`${integrations.status} in ('connected', 'error', 'syncing')`);
    if (patch.syncIntervalMinutes === 0) {
      await db.update(integrations).set({ nextSyncAt: null }).where(auto);
    } else {
      const next = new Date(Date.now() + patch.syncIntervalMinutes * 60_000);
      // Never push an imminent sync later than the new interval; pull a far-away one closer.
      await db
        .update(integrations)
        .set({ nextSyncAt: sql`least(coalesce(${integrations.lastSyncedAt}, now()) + make_interval(mins => ${patch.syncIntervalMinutes}), ${next})` })
        .where(and(auto, sql`${integrations.kind} <> 'gradescope'`));
    }
  }
}

/** "https://canvas.ucsd.edu/calendar" or "canvas.ucsd.edu" → "canvas.ucsd.edu". */
export function canvasHost(input: string): string {
  const host = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "");
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) throw new ApiError(400, "That doesn’t look like a Canvas address, such as canvas.school.edu.");
  return host;
}

/** Create (or rotate) the secret token behind the personal ICS subscription URL. */
export async function rotateCalendarToken(db: DB, userId: string, enable: boolean): Promise<string | null> {
  const token = enable ? randomBytes(24).toString("base64url") : null;
  await db.update(userSettings).set({ calendarToken: token, updatedAt: new Date() }).where(eq(userSettings.userId, userId));
  return token;
}

const termDTO = (t: typeof terms.$inferSelect): TermDTO => ({ id: t.id, name: t.name, startDate: t.startDate, endDate: t.endDate, week1Start: t.week1Start, finalsStart: t.finalsStart, finalsEnd: t.finalsEnd, timezone: t.timezone });

export async function listTerms(db: DB, userId: string) {
  return (await db.select().from(terms).where(eq(terms.userId, userId)).orderBy(terms.startDate)).map(termDTO);
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const termInputSchema = z.object({
  presetId: z.string().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  startDate: dateStr.optional(),
  endDate: dateStr.optional(),
  week1Start: dateStr.nullable().optional(),
  finalsStart: dateStr.nullable().optional(),
  finalsEnd: dateStr.nullable().optional(),
  timezone: z.string().max(64).optional(),
  makeCurrent: z.boolean().optional(),
});

export async function createTerm(db: DB, user: User, input: z.infer<typeof termInputSchema>): Promise<TermDTO> {
  const preset = input.presetId ? TERM_PRESETS.find((p) => p.id === input.presetId) : undefined;
  if (input.presetId && !preset) throw new ApiError(400, "Unknown preset.");
  const v = preset ?? input;
  if (!v.name || !v.startDate || !v.endDate) throw new ApiError(400, "Name, start and end date are required.");
  if (v.startDate > v.endDate) throw new ApiError(400, "Start date must be before end date.");
  const [t] = await db
    .insert(terms)
    .values({ userId: user.id, name: v.name, startDate: v.startDate, endDate: v.endDate, week1Start: v.week1Start ?? null, finalsStart: v.finalsStart ?? null, finalsEnd: v.finalsEnd ?? null, timezone: v.timezone ?? user.timezone, holidays: preset?.holidays ?? null })
    .returning();
  if (input.makeCurrent !== false) await db.update(userSettings).set({ currentTermId: t.id }).where(eq(userSettings.userId, user.id));
  return termDTO(t);
}

async function adoptSchoolTerm(db: DB, user: User, school: string | null) {
  const [cur] = await db.select({ currentTermId: userSettings.currentTermId }).from(userSettings).where(eq(userSettings.userId, user.id));
  const preset = cur?.currentTermId ? undefined : schoolTermOn(school, DateTime.now());
  if (!preset) return;
  const same = (await listTerms(db, user.id)).find((t) => t.name === preset.name && t.startDate === preset.startDate);
  if (same) await db.update(userSettings).set({ currentTermId: same.id }).where(eq(userSettings.userId, user.id));
  else await createTerm(db, user, { presetId: preset.id, makeCurrent: true });
}

export async function deleteTerm(db: DB, userId: string, id: string) {
  await db.update(userSettings).set({ currentTermId: null }).where(and(eq(userSettings.userId, userId), eq(userSettings.currentTermId, id)));
  await db.delete(terms).where(and(eq(terms.id, id), eq(terms.userId, userId)));
}

export async function listCourses(db: DB, userId: string): Promise<CourseDTO[]> {
  const rows = await db.select().from(courses).where(eq(courses.userId, userId)).orderBy(courses.code);
  const counts = await db
    .select({
      courseId: tasks.courseId,
      n: sql<number>`count(*)::int`,
      open: sql<number>`count(*) filter (where ${tasks.status} = 'open' and ${tasks.lifecycle} = 'active' and ${tasks.submissionStatus} not in ('submitted', 'graded', 'excused'))::int`,
    })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
    .groupBy(tasks.courseId);
  return rows.map((c) => ({
    id: c.id,
    code: c.code,
    name: c.name,
    color: c.color,
    archived: c.hidden,
    reminderOffsets: c.reminderOffsets ?? null,
    openCount: Number(counts.find((x) => x.courseId === c.id)?.open ?? 0),
    termId: c.termId,
    aliases: c.aliases,
    muted: c.muted,
    hidden: c.hidden,
    canvasCourseId: c.canvasCourseId,
    gradescopeCourseId: c.gradescopeCourseId,
    taskCount: Number(counts.find((x) => x.courseId === c.id)?.n ?? 0),
  }));
}

export const courseInputSchema = z.object({
  code: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().max(200).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  muted: z.boolean().optional(),
  hidden: z.boolean().optional(),
  termId: z.string().uuid().nullable().optional(),
  aliases: z.array(z.string().max(120)).max(30).optional(),
  /** null = use your default reminders; [] = no reminders for this course. */
  reminderOffsets: z.array(z.number().int().min(5).max(60 * 24 * 30)).max(12).nullable().optional(),
});

export async function createCourse(db: DB, user: User, input: z.infer<typeof courseInputSchema>) {
  if (!input.code) throw new ApiError(400, "Course code is required.");
  const code = normalizeCourseCode(input.code) ?? input.code;
  const termId = input.termId ?? null;
  await assertOwnedTerm(db, user.id, termId);
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    // The same course in the same term already exists (a repeated request): return it.
    await lockCourseIdentity(tx, user.id);
    const mine = await tx.select().from(courses).where(eq(courses.userId, user.id));
    const same = mine.find((c) => c.termId === termId && !c.hidden && courseKey(c.code) === courseKey(code));
    if (same) return same.id;
    const [c] = await tx.insert(courses).values({ userId: user.id, code, name: input.name ?? null, color: input.color ?? COURSE_COLORS[0], termId, isDemo: user.isDemo }).returning();
    return c.id;
  });
}

async function assertOwnedTerm(db: DB, userId: string, termId?: string | null) {
  if (!termId) return;
  const [term] = await db.select({ id: terms.id }).from(terms).where(and(eq(terms.userId, userId), eq(terms.id, termId)));
  if (!term) throw new ApiError(400, "Unknown term.");
}

export async function updateCourse(db: DB, userId: string, id: string, input: z.infer<typeof courseInputSchema>) {
  await assertOwnedTerm(db, userId, input.termId);
  const r = await db
    .update(courses)
    .set({
      ...input,
      code: input.code ? normalizeCourseCode(input.code) ?? input.code : undefined,
      reminderOffsets: input.reminderOffsets === undefined ? undefined : input.reminderOffsets === null ? null : [...new Set(input.reminderOffsets)].sort((a, b) => b - a),
      updatedAt: new Date(),
    })
    .where(and(eq(courses.id, id), eq(courses.userId, userId)))
    .returning();
  if (!r.length) throw new ApiError(404, "Course not found.");
}

/** Merge course `fromId` into `intoId` (e.g. "DSC190_FA26_A00" created separately from "DSC 190"). */
export async function mergeCourses(db: DB, userId: string, fromId: string, intoId: string) {
  if (fromId === intoId) return;
  const [from] = await db.select().from(courses).where(and(eq(courses.id, fromId), eq(courses.userId, userId)));
  const [into] = await db.select().from(courses).where(and(eq(courses.id, intoId), eq(courses.userId, userId)));
  if (!from || !into) throw new ApiError(404, "Course not found.");
  await db.update(tasks).set({ courseId: intoId }).where(and(eq(tasks.userId, userId), eq(tasks.courseId, fromId)));
  await db.update(courses).set({ aliases: [...new Set([...into.aliases, from.code, ...(from.name ? [from.name] : []), ...from.aliases])], canvasCourseId: into.canvasCourseId ?? from.canvasCourseId, gradescopeCourseId: into.gradescopeCourseId ?? from.gradescopeCourseId }).where(eq(courses.id, intoId));
  await db.delete(courses).where(eq(courses.id, fromId));
}

export async function deleteCourse(db: DB, userId: string, id: string) {
  await db.delete(courses).where(and(eq(courses.id, id), eq(courses.userId, userId)));
}
