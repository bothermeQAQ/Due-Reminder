import { authed } from "@/server/http";
import { gmailLabels } from "@/server/services/integrations";

export const GET = authed<{ id: string }>(async ({ db, user }, { id }) => ({ labels: await gmailLabels(db, user.id, id) }));
