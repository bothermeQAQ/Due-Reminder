/** Per-user processing context: timezone, current academic term, settings. */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { terms, userSettings, type User, type UserSettings } from "../db/schema";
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
    if (t) term = { name: t.name, startDate: t.startDate, endDate: t.endDate, week1Start: t.week1Start, finalsStart: t.finalsStart, finalsEnd: t.finalsEnd, timezone: t.timezone };
  }
  return { tz: user.timezone, term, termId: term ? tid ?? null : null, settings };
}
