import { authed } from "@/server/http";
import { listBlocks } from "@/server/community/safety";

export const GET = authed(async ({ db, user }) => ({ blocks: await listBlocks(db, user) }));
