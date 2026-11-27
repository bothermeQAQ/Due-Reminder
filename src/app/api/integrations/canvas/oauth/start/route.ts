import { z } from "zod";
import { authed, demoGuard, readJson } from "@/server/http";
import { startCanvasOAuth } from "@/server/services/integrations";

export const POST = authed(async ({ db, user, req }) => {
  demoGuard(user, "connect a real Canvas account");
  const { baseUrl } = await readJson(req, z.object({ baseUrl: z.string().max(300) }));
  return { url: await startCanvasOAuth(db, user, baseUrl) };
});
