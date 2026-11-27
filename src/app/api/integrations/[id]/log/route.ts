import { and, desc, eq } from "drizzle-orm";
import { authed } from "@/server/http";
import { syncRuns } from "@/server/db/schema";
import { processedMessageLog } from "@/server/services/integrations";

export const GET = authed<{ id: string }>(async ({ db, user }, { id }) => {
  const runs = await db.select().from(syncRuns).where(and(eq(syncRuns.integrationId, id), eq(syncRuns.userId, user.id))).orderBy(desc(syncRuns.startedAt)).limit(20);
  const messages = await processedMessageLog(db, user.id, id).catch(() => []);
  return { runs, messages };
});
