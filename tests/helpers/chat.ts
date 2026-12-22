/** Synthetic schools, rooms and accounts for class chat tests. No real people or schools. */
import { eq } from "drizzle-orm";
import type { DB } from "../../src/server/db/client";
import * as s from "../../src/server/db/schema";
import { createUser } from "./db";
import { offeringKey } from "../../src/server/community/names";

export const day = (offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

/** Dates inside a term chosen for today, as "MM-DD" can't be when tests run all year. */
export const nextFall = () => {
  const today = day(0);
  const year = Number(today.slice(0, 4)) + (today.slice(5) > "12-01" ? 1 : 0);
  return { fall: { termSeason: "fall" as const, termYear: year, endsOn: `${year}-12-12` }, winter: { termSeason: "winter" as const, termYear: year + 1, endsOn: `${year + 1}-03-20` } };
};

export async function seedSchool(db: DB, name = "Example University", domains = ["example.edu"]) {
  const [school] = await db.insert(s.chatInstitutions).values({ name, emailDomains: domains }).returning();
  return school;
}

export async function seedRoom(db: DB, school: s.ChatInstitution, opts: { code?: string; year?: number; season?: "fall" | "winter" | "spring"; startsOn?: string | null; endsOn?: string; status?: string; title?: string } = {}) {
  const code = opts.code ?? "DSC 190";
  const year = opts.year ?? 2026;
  const season = opts.season ?? "fall";
  const [room] = await db
    .insert(s.chatRooms)
    .values({
      institutionId: school.id,
      offeringKey: offeringKey(school.id, year, season, code),
      courseCode: code,
      courseTitle: opts.title ?? "Data Science Tools",
      termSeason: season,
      termYear: year,
      termLabel: `${season[0].toUpperCase()}${season.slice(1)} ${year}`,
      startsOn: opts.startsOn === undefined ? day(-30) : opts.startsOn,
      endsOn: opts.endsOn ?? day(60),
      status: opts.status ?? "open",
    })
    .returning();
  return room;
}

export async function makeAdmin(db: DB, user: s.User) {
  await db.insert(s.staffRoles).values({ userId: user.id, role: "platform_admin", grantedBy: "cli" });
}

export async function student(db: DB, email: string, opts: { verified?: boolean; isDemo?: boolean } = {}) {
  return createUser(db, email, { verified: opts.verified ?? true, isDemo: opts.isDemo });
}

/** Fresh row, as a route would load it from the session. */
export async function reload(db: DB, user: s.User): Promise<s.User> {
  const [u] = await db.select().from(s.users).where(eq(s.users.id, user.id));
  return u;
}

export async function resetLimits(db: DB) {
  await db.delete(s.rateLimits);
}

let n = 0;
export const clientId = () => `c${Date.now().toString(36)}${(n++).toString(36).padStart(4, "0")}`;

export const join = (rulesVersion: string, displayName: string, extra: { section?: string | null; courseId?: string | null } = {}) => ({ displayName, acceptRules: true as const, rulesVersion, ...extra });
