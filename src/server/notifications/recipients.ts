import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { users, userIdentities, userSettings } from "../db/schema";

/** Only addresses proved on this account. Never redirect an old preference to another inbox. */
export async function reminderRecipients(db: DB, userId: string) {
  const rows = await db.select({
    primary: users.email, verified: users.emailVerifiedAt, alternate: userIdentities.email,
    preference: userSettings.notificationEmail, channels: userSettings.channels,
  }).from(users)
    .leftJoin(userSettings, eq(users.id, userSettings.userId))
    .leftJoin(userIdentities, and(eq(users.id, userIdentities.userId), eq(userIdentities.emailVerified, true)))
    .where(and(eq(users.id, userId), eq(users.isDemo, false)));
  const account = rows[0];
  const addresses = new Set<string>();
  if (account?.verified) {
    addresses.add(account.primary.toLowerCase());
    for (const { alternate } of rows) if (alternate) addresses.add(alternate.toLowerCase());
  }
  const selected = (account?.preference ?? account?.primary)?.toLowerCase();
  return { addresses: [...addresses], recipient: selected && addresses.has(selected) ? selected : null, enabled: account?.channels?.email ?? false };
}
