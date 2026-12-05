import { GeminiConsent } from "@/components/app/GeminiConsent";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { getSettings } from "@/server/services/settings";
import { WelcomeFlow } from "./WelcomeFlow";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set up" };

export default async function WelcomePage() {
  const db = getDb();
  const user = await currentUser(db);
  if (!user) redirect("/login");
  const s = await getSettings(db, user);
  return <GeminiConsent key={s.user.id} settings={s}><WelcomeFlow initial={s} user={{ email: user.email, name: user.name, isDemo: user.isDemo, demoExpiresAt: null, timezone: user.timezone }} /></GeminiConsent>;
}
