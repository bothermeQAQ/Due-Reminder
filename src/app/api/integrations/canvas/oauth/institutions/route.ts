import { authed } from "@/server/http";
import { canvasInstitutions } from "@/server/services/integrations";

/** Schools that offer Canvas sign-in here (their Canvas administrators issued a developer key). */
export const GET = authed(async () => ({ institutions: canvasInstitutions() }));
