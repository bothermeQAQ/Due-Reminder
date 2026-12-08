import { authed } from "@/server/http";

export const GET = authed(async ({ user }) => ({
  id: user.id,
  email: user.email,
  name: user.name,
  timezone: user.timezone,
  isDemo: user.isDemo,
  demoExpiresAt: user.demoExpiresAt,
  emailVerified: !!user.emailVerifiedAt,
  hasPassword: !!user.passwordHash,
}));
