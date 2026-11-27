import { z } from "zod";
import { authed, readJson } from "@/server/http";
import { disconnectIntegration, updateIntegration } from "@/server/services/integrations";

const patch = z.object({
  label: z.string().max(100).optional(),
  autoSync: z.boolean().optional(),
  includeAllEvents: z.boolean().optional(),
  course: z.object({ code: z.string().max(40).nullable().optional(), name: z.string().max(200).nullable().optional() }).optional(),
  gmailFilters: z
    .object({
      senders: z.array(z.string().trim().max(100)).max(30),
      courses: z.array(z.string().trim().max(40)).max(30),
      labels: z.array(z.string().trim().max(100)).max(20),
      lookbackDays: z.number().int().min(1).max(180),
      keywords: z.boolean(),
    })
    .optional(),
});

export const PATCH = authed<{ id: string }>(async ({ db, user, req }, { id }) => {
  await updateIntegration(db, user.id, id, await readJson(req, patch));
  return { ok: true };
});

export const DELETE = authed<{ id: string }>(async ({ db, user, req }, { id }) => disconnectIntegration(db, user.id, id, req.nextUrl.searchParams.get("deleteData") === "1"));
