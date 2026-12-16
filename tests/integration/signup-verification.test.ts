import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import type { DB } from "../../src/server/db/client";
import { rateLimits, signupCodes, users } from "../../src/server/db/schema";
import { register } from "../../src/server/services/signup-verification";
import { sendVerificationEmail, verifyEmail } from "../../src/server/services/account-email";
import { requestPasswordReset, resetPassword } from "../../src/server/services/password-reset";

describe("email registration", () => {
  let db: DB;
  let close: () => Promise<void>;
  const input = { email: "student@example.edu", password: "a-long-password", supportsEmailCode: true };
  beforeAll(async () => { ({ db, close } = await createTestDb()); });
  afterAll(async () => { await close(); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("delivers a single-use code, replaces it on resend and creates the account only after verification", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    const codes: string[] = [];
    const messages: { text: string; html: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.resend.com/emails");
      const message = JSON.parse(String(init.body));
      messages.push(message);
      expect(message.to).toEqual([input.email]);
      codes.push(/code is (\d{6})/.exec(message.text)![1]);
      return Response.json({ id: "local-message" });
    });
    await expect(register(db, { ...input, supportsEmailCode: false })).rejects.toThrow("Update");
    expect(await register(db, input)).toBeNull();
    expect(messages[0].text).not.toContain("http");
    expect(messages[0].html).not.toContain("<a ");
    expect(messages[0].html).toContain(codes[0]);
    expect(await db.select().from(users)).toHaveLength(0);
    await expect(register(db, input)).rejects.toThrow("Too many requests");
    // Expire both the code and its resend cooldown, without relying on wall-clock sleeps.
    await db.update(signupCodes).set({ expiresAt: new Date(0) });
    await expect(register(db, { ...input, code: codes[0] })).rejects.toThrow("expired");
    await db.update(rateLimits).set({ windowStart: new Date(0) });
    expect(await register(db, input)).toBeNull();
    if (codes[1] !== codes[0]) await expect(register(db, { ...input, code: codes[0] })).rejects.toThrow("incorrect");
    const user = await register(db, { ...input, code: codes[1] });
    expect(user?.emailVerifiedAt).toBeInstanceOf(Date);
    await expect(register(db, { ...input, code: codes[1] })).rejects.toThrow("incorrect");
    expect(await db.select().from(signupCodes)).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.email, input.email))).toHaveLength(1);
  });

  it("cannot opt out of verification, including with an old client, a personal address or an alias", async () => {
    vi.stubEnv("REQUIRE_SIGNUP_EMAIL_CODE", "false");
    vi.stubEnv("SIGNUP_AUDIENCE", "typo");
    vi.stubEnv("SCHOOL_EMAIL_DOMAINS", "school.edu, students.college.ac.uk");
    vi.stubEnv("SMTP_HOST", "");
    vi.stubEnv("SMTP_URL", "");
    vi.stubEnv("RESEND_API_KEY", "");
    for (const email of ["x@gmail.com", "x@other.edu", "x@school.edu.example.com", "x@sub.school.edu", "x+tag@school.edu"]) {
      await expect(register(db, { ...input, email })).rejects.toMatchObject({ status: 400 });
    }
    await expect(register(db, { ...input, supportsEmailCode: undefined })).rejects.toThrow("Update");
    await expect(register(db, { ...input, email: " X@students.college.ac.uk " })).rejects.toMatchObject({ status: 503 });
    vi.stubEnv("SIGNUP_AUDIENCE", "verified");
    await expect(register(db, { ...input, email: "x@gmail.com" })).rejects.toMatchObject({ status: 503 });
    expect(await db.select().from(users).where(eq(users.email, "x@gmail.com"))).toHaveLength(0);
  });

  it("consumes a valid code even if the email is already taken", async () => {
    const email = "taken@example.edu";
    await createUser(db, email);
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    let code = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      code = /code is (\d{6})/.exec(JSON.parse(String(init.body)).text)![1];
      return Response.json({ id: "sent" });
    });
    await register(db, { ...input, email });
    await expect(register(db, { ...input, email, code })).rejects.toMatchObject({ status: 409 });
    await expect(register(db, { ...input, email, code })).rejects.toThrow("incorrect");
  });

  it("keeps codes mandatory for general signup and limits Gmail aliases as one mailbox", async () => {
    vi.stubEnv("SIGNUP_AUDIENCE", "verified");
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    let code = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      code = /code is (\d{6})/.exec(JSON.parse(String(init.body)).text)![1];
      return Response.json({ id: "sent" });
    });
    const email = "check.name@gmail.com";
    expect(await register(db, { ...input, email })).toBeNull();
    await expect(register(db, { ...input, email: "checkname@gmail.com" })).rejects.toMatchObject({ status: 429 });
    await expect(register(db, { ...input, email: "checkname@gmail.com", code })).rejects.toThrow("incorrect");
    expect((await register(db, { ...input, email, code }))?.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it("keeps the delivered signup code when a resend fails", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    let code: string | undefined;
    const email = "retry-code@example.edu";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      code = /code is (\d{6})/.exec(JSON.parse(String(init.body)).text)![1];
      return Response.json({ id: "sent" });
    });
    await register(db, { ...input, email });
    await db.update(rateLimits).set({ windowStart: new Date(0) });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    await expect(register(db, { ...input, email })).rejects.toThrow("couldn’t send");
    expect((await register(db, { ...input, email, code }))?.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it("keeps a legacy user's verification link when resending fails", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    const user = await createUser(db, "retry-verification@example.edu");
    const mail = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "sent" }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", mail);
    const { token } = await sendVerificationEmail(db, user);
    const message = JSON.parse(mail.mock.calls[0][1].body);
    expect(message.html).toContain("/verify?token=" + token);
    expect(message.text).toContain("/verify?token=" + token);
    await expect(sendVerificationEmail(db, user)).rejects.toThrow("Email delivery failed");
    expect(await verifyEmail(db, token!)).toEqual({ userId: user.id });
  });

  it("a delayed verification email cannot replace a newer link or reopen a verified account", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    for (const redeem of [false, true]) {
      const user = await createUser(db);
      let deliver!: (response: Response) => void;
      const delivery = new Promise<Response>(resolve => { deliver = resolve; });
      const mail = vi.fn().mockReturnValueOnce(delivery).mockResolvedValueOnce(Response.json({ id: "newer" }));
      vi.stubGlobal("fetch", mail);
      const earlier = sendVerificationEmail(db, user, new Date(Date.now() - 1000));
      await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
      const latest = await sendVerificationEmail(db, user);
      if (redeem) await verifyEmail(db, latest.token!);
      deliver(Response.json({ id: "older" }));
      expect(await earlier).toEqual({ sent: false });
      if (!redeem) await verifyEmail(db, latest.token!);
    }
  });

  it("keeps the delivered password reset link when a replacement cannot be sent", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    vi.stubGlobal("fetch", async () => Response.json({ id: "sent" }));
    const user = await createUser(db, "retry-reset@example.edu");
    const first = await requestPasswordReset(db, user.email);
    const second = await requestPasswordReset(db, user.email);
    await expect(resetPassword(db, first.token!, input.password)).rejects.toThrow(/invalid/);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    // The answer is the same as for an unknown address, so a failed send never reveals the account.
    await expect(requestPasswordReset(db, user.email)).resolves.toEqual({});
    expect(await resetPassword(db, second.token!, input.password)).toEqual({ userId: user.id });
  });

  it("keeps a delayed delivery from replacing a newer link or reopening a completed reset", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    const user = await createUser(db, "order-reset@example.edu");
    for (const redeem of [false, true]) {
      let markSending!: () => void;
      const sending = new Promise<void>(resolve => { markSending = resolve; });
      let deliver!: (response: Response) => void;
      const delivery = new Promise<Response>(resolve => { deliver = resolve; });
      const mail = vi.fn()
        .mockImplementationOnce(() => { markSending(); return delivery; })
        .mockImplementationOnce(async () => Response.json({ id: "newer" }));
      vi.stubGlobal("fetch", mail);
      const earlier = requestPasswordReset(db, user.email, new Date(Date.now() - 1000));
      await sending;
      const latest = await requestPasswordReset(db, user.email);
      if (redeem) await resetPassword(db, latest.token!, input.password);
      deliver(Response.json({ id: "earlier" }));
      expect(await earlier).toEqual({});
      if (!redeem) await resetPassword(db, latest.token!, input.password);
    }
  });

  it("leaves no account or usable challenge after a delivery failure", async () => {
    vi.stubEnv("RESEND_API_KEY", "local-test-key");
    vi.stubEnv("EMAIL_FROM", "accounts@example.edu");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const email = "delivery-failed@example.edu";
    await expect(register(db, { ...input, email })).rejects.toThrow("couldn’t send");
    expect(await db.select().from(signupCodes)).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(0);
  });
});
