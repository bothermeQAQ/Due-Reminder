import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { staffScope } from "@/server/community/access";
import { AdminNav } from "@/components/admin/AdminNav";

export const dynamic = "force-dynamic";

/** Class chat moderation. The server decides who is staff; everyone else gets a plain 404. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const db = getDb();
  const user = await currentUser(db);
  const scope = user ? await staffScope(db, user) : null;
  if (!scope) notFound();
  return (
    <div className="mx-auto max-w-[960px] [overflow-wrap:anywhere]">
      <AdminNav>{children}</AdminNav>
    </div>
  );
}
