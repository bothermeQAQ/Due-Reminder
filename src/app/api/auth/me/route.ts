import { authed } from "@/server/http";
import { staffScope } from "@/server/community/access";

export const GET = authed(async ({ db, user }) => {
  const scope = await staffScope(db, user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    timezone: user.timezone,
    isDemo: user.isDemo,
    demoExpiresAt: user.demoExpiresAt,
    emailVerified: !!user.emailVerifiedAt,
    hasPassword: !!user.passwordHash,
    chatStaff: scope ? (scope.admin ? "admin" : "moderator") : null,
  };
});
