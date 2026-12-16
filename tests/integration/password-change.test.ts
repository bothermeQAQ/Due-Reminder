import { expect, it } from "vitest";
import { createTestDb } from "../helpers/db";
import * as s from "../../src/server/db/schema";
import { changePassword, login, signup } from "../../src/server/services/accounts";
import { resetPassword } from "../../src/server/services/password-reset";
import { sha256 } from "../../src/server/security/crypto";

it("a password change revokes old links and sessions and cannot be overwritten by a stale request", async () => {
  const { db, close } = await createTestDb();
  try {
    const user = await signup(db, { email: "change@example.edu", password: "original-password" });
    const expiresAt = new Date(Date.now() + 60000);
    await db.insert(s.sessions).values({ id: "session", userId: user.id, expiresAt });
    await db.insert(s.passwordResets).values({ id: sha256("old-link"), userId: user.id, expiresAt });
    await changePassword(db, user, "original-password", "new-password");
    expect(await db.select().from(s.sessions)).toHaveLength(0);
    await expect(resetPassword(db, "old-link", "other-password")).rejects.toMatchObject({ code: "invalid_token" });
    await expect(changePassword(db, user, "original-password", "stale-password")).rejects.toMatchObject({ status: 409 });
    expect((await login(db, user.email, "new-password")).id).toBe(user.id);
  } finally {
    await close();
  }
});
