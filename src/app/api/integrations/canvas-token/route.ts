import { authed } from "@/server/http";
import { connectCanvasToken } from "@/server/services/integrations";

/** Retired: new Canvas connections use the Calendar Feed or the school's Canvas sign-in. */
export const POST = authed(async () => connectCanvasToken());
