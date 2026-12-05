import { GeminiConsent } from "@/components/app/GeminiConsent";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { getSettings } from "@/server/services/settings";
import { AppShell } from "@/components/app/AppShell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const db = getDb();
  const user = await currentUser(db);
  if (!user) redirect("/login");
  // New accounts go through onboarding first (it can be skipped).
  const s = await getSettings(db, user);
  if (!s.onboardedAt && !user.isDemo) redirect("/welcome");
  return <GeminiConsent key={s.user.id} settings={s}><AppShell user={{ email: user.email, name: user.name, isDemo: user.isDemo, demoExpiresAt: user.demoExpiresAt?.toISOString() ?? null, timezone: user.timezone }}>{children}</AppShell></GeminiConsent>;
}
