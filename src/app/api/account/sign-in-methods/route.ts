import { authed } from "@/server/http";
import { signInMethods } from "@/server/services/sign-in";

export const GET = authed(async ({ db, user }) => signInMethods(db, user));
