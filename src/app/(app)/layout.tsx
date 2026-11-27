import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { AppShell } from "@/components/shell/AppShell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser(getDb());
  if (!user) redirect("/login");
  return <AppShell user={{ email: user.email, name: user.name, isDemo: user.isDemo, demoExpiresAt: user.demoExpiresAt?.toISOString() ?? null, timezone: user.timezone }}>{children}</AppShell>;
}
