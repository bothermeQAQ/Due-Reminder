import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { staffScope } from "@/server/community/access";

/** Schools, bans and the activity log are for platform administrators, not course moderators. */
export async function AdminOnly({ children }: { children: React.ReactNode }) {
  const db = getDb();
  const user = await currentUser(db);
  const scope = user ? await staffScope(db, user) : null;
  if (!scope?.admin) notFound();
  return <>{children}</>;
}
