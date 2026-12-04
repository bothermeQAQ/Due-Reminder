/**
 * Course identity: which of the student's courses a candidate's course hint means, creating it once
 * when none fits.
 *
 * Strongest evidence first: a platform id (Canvas, Gradescope), then a standard course code
 * ("DSC 190", also when seen as "DSC190_FA26_A00"), then the label a source gave for a course
 * without a standard code ("DSC Capstone"), compared with a course's code, name and aliases.
 * Different ids on the same platform are different offerings (another term or section) and never
 * match. Course creation is serialized per student, so concurrent imports can't each create one.
 */
import { eq, sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { courses, userSettings, type Course } from "../db/schema";
import { normalizeCourseCode, pickCourseColor } from "../core/normalize";
import type { Candidate } from "../core/types";

type Hint = NonNullable<Candidate["course"]>;
type PlatformIds = { canvasCourseId?: string | null; gradescopeCourseId?: string | null };

function norm(s: string | null | undefined) {
  return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Comparable form of a course label: its standard code when it has one ("dsc 190"), else its words ("dsc capstone"). */
export function courseKey(label: string | null | undefined): string {
  return norm(normalizeCourseCode(label) ?? label);
}

/** Different ids on the same platform: separate offerings, whatever their codes. */
export function conflictingIds(a: PlatformIds, b: PlatformIds): boolean {
  return (!!a.canvasCourseId && !!b.canvasCourseId && a.canvasCourseId !== b.canvasCourseId) ||
    (!!a.gradescopeCourseId && !!b.gradescopeCourseId && a.gradescopeCourseId !== b.gradescopeCourseId);
}

/** Among several matches: the current term's, then one without a term, then visible, then the oldest. */
function preferred(matches: Course[], termId: string | null): Course | null {
  const rank = (x: Course) => (termId && x.termId === termId ? 0 : x.termId ? 2 : 1);
  return matches.slice().sort((a, b) => rank(a) - rank(b) || Number(a.hidden) - Number(b.hidden) ||
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0] ?? null;
}

/** Whether a hint says anything about which course it is. */
export function hasCourseIdentity(hint: Candidate["course"]): hint is Hint {
  return !!hint && !!(hint.code || hint.name || hint.canvasCourseId || hint.gradescopeCourseId || hint.aliases?.length);
}

export function findCourse(list: Course[], hint: Hint, termId: string | null = null): Course | null {
  if (hint.canvasCourseId) {
    const c = list.find((x) => x.canvasCourseId === hint.canvasCourseId);
    if (c) return c;
  }
  if (hint.gradescopeCourseId) {
    const c = list.find((x) => x.gradescopeCourseId === hint.gradescopeCourseId);
    if (c) return c;
  }
  const pool = list.filter((x) => !conflictingIds(x, hint));
  const labels = [hint.code, hint.name, ...(hint.aliases ?? [])];
  const codes = [...new Set(labels.map((s) => normalizeCourseCode(s)).filter(Boolean) as string[])];
  for (const code of codes) {
    const c = preferred(pool.filter((x) => x.code === code || x.aliases.some((a) => normalizeCourseCode(a) === code)), termId);
    if (c) return c;
  }
  const names = [...new Set(labels.map(norm).filter(Boolean))];
  for (const n of names) {
    const c = preferred(pool.filter((x) => norm(x.code) === n || norm(x.name) === n || x.aliases.some((a) => norm(a) === n)), termId);
    if (c) return c;
  }
  return null;
}

/** Serializes course creation for one student until the surrounding transaction ends. */
export async function lockCourseIdentity(db: DB, userId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(${COURSE_LOCK}, hashtext(${userId}))`);
}
const COURSE_LOCK = 0x44526331;

async function currentTermId(db: DB, userId: string): Promise<string | null> {
  const [s] = await db.select({ termId: userSettings.currentTermId }).from(userSettings).where(eq(userSettings.userId, userId));
  return s?.termId ?? null;
}

/**
 * Returns the course for a hint, creating it when the hint carries a recognisable code, name or
 * platform id. Learns new aliases / platform ids as they are seen. Call inside a transaction when
 * `create` is set, so the identity lock holds until the new course is committed.
 */
export async function resolveCourse(
  db: DB,
  userId: string,
  list: Course[],
  hint: Candidate["course"],
  opts: { create: boolean; isDemo?: boolean; termId?: string | null },
): Promise<Course | null> {
  if (!hasCourseIdentity(hint)) return null;
  const termId = opts.termId !== undefined ? opts.termId : await currentTermId(db, userId);
  let found = findCourse(list, hint, termId);
  if (!found && opts.create) {
    // Another import may have created it since `list` was read: wait for it, then look again.
    await lockCourseIdentity(db, userId);
    list.splice(0, list.length, ...(await db.select().from(courses).where(eq(courses.userId, userId))));
    found = findCourse(list, hint, termId);
  }
  if (found) {
    const existing = found;
    const newAliases = [hint.code, hint.name, ...(hint.aliases ?? [])].filter(
      (a): a is string => !!a && a !== existing.code && a !== existing.name && !existing.aliases.includes(a),
    );
    const patch: Partial<Course> = {};
    if (newAliases.length) patch.aliases = [...new Set([...existing.aliases, ...newAliases])].slice(0, 30);
    if (hint.canvasCourseId && !existing.canvasCourseId) patch.canvasCourseId = hint.canvasCourseId;
    if (hint.gradescopeCourseId && !existing.gradescopeCourseId) patch.gradescopeCourseId = hint.gradescopeCourseId;
    if (!existing.name && hint.name && normalizeCourseCode(hint.name) !== hint.name) patch.name = hint.name;
    if (Object.keys(patch).length && opts.create) {
      await db.update(courses).set({ ...patch, updatedAt: new Date() }).where(eq(courses.id, existing.id));
      Object.assign(existing, patch);
    }
    return existing;
  }
  if (!opts.create) return null;
  const code = normalizeCourseCode(hint.code) ?? normalizeCourseCode(hint.name) ?? normalizeCourseCode(hint.aliases?.[0]) ?? (hint.name ?? hint.code ?? "Course").slice(0, 40);
  const aliases = [hint.code, hint.name, ...(hint.aliases ?? [])].filter((a): a is string => !!a && a !== code);
  const [created] = await db
    .insert(courses)
    .values({
      userId,
      code,
      name: hint.name && hint.name !== code ? hint.name : null,
      aliases: [...new Set(aliases)],
      canvasCourseId: hint.canvasCourseId ?? null,
      gradescopeCourseId: hint.gradescopeCourseId ?? null,
      color: pickCourseColor(list.length),
      termId,
      isDemo: opts.isDemo ?? false,
    })
    .returning();
  list.push(created);
  return created;
}
