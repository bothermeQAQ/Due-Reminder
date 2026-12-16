import { schoolSignup } from "@/server/auth/enrollment";
import { publicRoute } from "@/server/http";
import { availableProviders } from "@/server/auth/providers";
import { emailConfigured } from "@/server/notifications/channels";

/** Which sign-in methods this server offers. No configuration values are returned. */
export const GET = publicRoute(async () => ({ ...availableProviders(), schoolSignup: schoolSignup(), email: emailConfigured() }));
