import { eq } from "drizzle-orm";
import { DateTime } from "luxon";
import { authed, readJson } from "@/server/http";
import { createTerm, listTerms, termInputSchema } from "@/server/services/settings";
import { TERM_PRESETS, presetsForSchool } from "@/server/core/terms";
import { schoolById, typicalTerms } from "@/server/core/schools";
import { userSettings } from "@/server/db/schema";
import type { TermListDTO, TermPresetDTO } from "@/lib/types";

const presetDTO = (p: (typeof TERM_PRESETS)[number]): TermPresetDTO => ({ ...p, week1Start: p.week1Start ?? null, finalsStart: p.finalsStart ?? null, finalsEnd: p.finalsEnd ?? null, timezone: p.timezone ?? "UTC" });

export const GET = authed(async ({ db, user }): Promise<TermListDTO> => {
  const [terms, [s]] = await Promise.all([listTerms(db, user.id), db.select({ school: userSettings.school, schoolId: userSettings.schoolId }).from(userSettings).where(eq(userSettings.userId, user.id))]);
  const school = schoolById(s?.schoolId);
  const schoolPresets = presetsForSchool(s?.school).map(presetDTO);
  // Typical dates only for a school picked from the list, and only when it has no published calendar here.
  const typical = school && !schoolPresets.length ? typicalTerms(school.calendar, DateTime.now().setZone(user.timezone)) : [];
  return { terms, presets: TERM_PRESETS.map(presetDTO), school, schoolPresets, typical };
});
export const POST = authed(async ({ db, user, req }) => createTerm(db, user, await readJson(req, termInputSchema)));
