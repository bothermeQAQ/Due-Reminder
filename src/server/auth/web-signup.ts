import { schoolSignup } from "./enrollment";
import { availableProviders } from "./providers";
import { emailConfigured } from "../notifications/channels";

/** Keep public entry points in sync with the methods the web signup form can offer. */
export function webSignup(providers = availableProviders()) {
  const school = schoolSignup();
  const mail = emailConfigured();
  const google = providers.google;
  const apple = !school && providers.apple;
  return { school, mail, providers: { google, apple }, available: mail || google || apple };
}
