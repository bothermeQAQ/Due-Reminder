/** Per-user processing context: timezone, current academic term, settings. */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { terms, userSettings, type User, type UserSettings } from "../db/schema";
import { TERM_PRESETS } from "../core/terms";
import type { TermInfo } from "../core/types";

export interface UserContext {
  tz: string;
  term: TermInfo | null;
  termId: string | null;
  settings: UserSettings;
}

export async function userContext(db: DB, user: User, termId?: string | null): Promise<UserContext> {
  let [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, user.id));
  if (!settings) [settings] = await db.insert(userSettings).values({ userId: user.id }).returning();
  const tid = termId ?? settings.currentTermId;
  let term: TermInfo | null = null;
  if (tid) {
    const [t] = await db.select().from(terms).where(and(eq(terms.id, tid), eq(terms.userId, user.id)));
    if (t) term = { name: t.name, startDate: t.startDate, endDate: t.endDate, week1Start: t.week1Start, finalsStart: t.finalsStart, finalsEnd: t.finalsEnd, timezone: t.timezone, holidays: t.holidays ?? presetHolidays(t) };
  }
  return { tz: user.timezone, term, termId: term ? tid ?? null : null, settings };
}

/** Terms created before holidays were stored: the holidays of the preset they were made from, matched on name and dates. */
function presetHolidays(t: { name: string; startDate: string; endDate: string }): TermInfo["holidays"] {
  return TERM_PRESETS.find((p) => p.name === t.name && p.startDate === t.startDate && p.endDate === t.endDate)?.holidays ?? null;
}
