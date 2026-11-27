/** Resolve a candidate's course hint to one of the user's courses (creating it if needed). */
import { eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { courses, userSettings, type Course } from "../db/schema";
import { normalizeCourseCode, pickCourseColor } from "../core/normalize";
import type { Candidate } from "../core/types";

function norm(s: string | null | undefined) {
  return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function findCourse(list: Course[], hint: NonNullable<Candidate["course"]>): Course | null {
  if (hint.canvasCourseId) {
    const c = list.find((x) => x.canvasCourseId === hint.canvasCourseId);
    if (c) return c;
  }
  if (hint.gradescopeCourseId) {
    const c = list.find((x) => x.gradescopeCourseId === hint.gradescopeCourseId);
    if (c) return c;
  }
  const codes = [hint.code, hint.name, ...(hint.aliases ?? [])].map((s) => normalizeCourseCode(s)).filter(Boolean) as string[];
  for (const code of codes) {
    const c = list.find((x) => x.code === code || x.aliases.some((a) => normalizeCourseCode(a) === code));
    if (c) return c;
  }
  const names = [hint.name, hint.code, ...(hint.aliases ?? [])].map(norm).filter(Boolean);
  for (const n of names) {
    const c = list.find((x) => norm(x.name) === n || x.aliases.some((a) => norm(a) === n));
    if (c) return c;
  }
  return null;
}

/**
 * Returns the course id for a hint, creating the course when the hint carries a recognisable
 * code or name. Learns new aliases / platform ids as they are seen.
 */
export async function resolveCourse(
  db: DB,
  userId: string,
  list: Course[],
  hint: Candidate["course"],
  opts: { create: boolean; isDemo?: boolean },
): Promise<Course | null> {
  if (!hint || (!hint.code && !hint.name && !hint.canvasCourseId && !hint.gradescopeCourseId && !hint.aliases?.length)) return null;
  const existing = findCourse(list, hint);
  if (existing) {
    const newAliases = [hint.code, hint.name, ...(hint.aliases ?? [])].filter(
      (a): a is string => !!a && a !== existing.code && a !== existing.name && !existing.aliases.includes(a),
    );
    const patch: Partial<Course> = {};
    if (newAliases.length) patch.aliases = [...existing.aliases, ...newAliases].slice(0, 30);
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
  const [settings] = await db.select({ termId: userSettings.currentTermId }).from(userSettings).where(eq(userSettings.userId, userId));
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
      termId: settings?.termId ?? null,
      isDemo: opts.isDemo ?? false,
    })
    .returning();
  list.push(created);
  return created;
}
