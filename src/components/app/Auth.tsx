"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { Button, ErrorText, Field, Input, Logo, buttonClass, cn } from "@/components/ui";
import { ProviderButtons, signInErrorMessage, type Providers } from "./ProviderButtons";

export function AuthLayout({ title, sub, children, footer }: { title: string; sub?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <header className="px-5 pt-6 sm:px-8">
        <Link href="/" aria-label="Due Reminder home">
          <Logo />
        </Link>
      </header>
      <main className="flex flex-1 items-start justify-center px-5 pb-16 pt-[10vh]">
        <div className="w-full max-w-[360px]">
          <h1 className="tracking-tight text-[30px] font-semibold leading-tight text-ink">{title}</h1>
          {sub && <p className="mt-2 text-body text-ink-2">{sub}</p>}
          <div className="mt-7">{children}</div>
          {footer && <div className="mt-6 border-t border-line pt-4 text-small text-ink-3">{footer}</div>}
        </div>
      </main>
    </div>
  );
}

export function SignInForm({ providers, canSignup, error }: { providers: Providers; canSignup: boolean; error?: string | null }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(signInErrorMessage(error));
  return (
    <AuthLayout
      title="Sign in"
      footer={canSignup && (
        <>
          New here?{" "}
          <Link href="/signup" className="font-medium text-accent-text hover:underline">
            Create an account
          </Link>
        </>
      )}
    >
      <ProviderButtons providers={providers} className="mb-4" />
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            await api("/api/auth/login", { method: "POST", json: { email, password } });
            window.location.assign("/today");
          } catch (e2) {
            setErr(e2);
            setBusy(false);
          }
        }}
      >
        <Field label="Email">{(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <ErrorText error={err} />
        <div className="flex items-center justify-between gap-3">
          <Link href="/forgot" className="text-small text-ink-3 hover:text-ink">
            Forgot password?
          </Link>
          <Button type="submit" variant="primary" loading={busy}>
            Sign in
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}

export function SignUpForm({ providers, school, mail }: { providers: Providers; school: boolean; mail: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [resendIn, setResendIn] = useState(0);
  const resendAt = useRef(0);
  const countingDown = resendIn > 0;
  useEffect(() => {
    if (!countingDown) return;
    // A background tab can miss timer ticks while the student checks their inbox.
    const update = () => setResendIn(Math.max(0, Math.ceil((resendAt.current - Date.now()) / 1000)));
    const timer = setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [countingDown]);
  async function submit(verifyCode?: string) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setNotice("");
    try {
      const result = await api<{ verificationRequired?: boolean }>("/api/auth/signup", { method: "POST", json: {
        email, password, name: name || undefined, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, supportsEmailCode: true, code: verifyCode,
      } });
      if (result.verificationRequired) {
        if (verifying) setNotice("New code sent.");
        resendAt.current = Date.now() + 60_000;
        setResendIn(60);
        setCode("");
        setVerifying(true);
      } else window.location.assign("/welcome");
    } catch (error) {
      setErr(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout
      title={verifying ? "Verify your email" : "Create your account"}
      sub={verifying ? `Enter the six-digit code sent to ${email}.` : undefined}
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-accent-text hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      {!verifying && <ProviderButtons providers={providers} className="mb-4" showDivider={mail} />}
      {!mail ? <p role="status" className="text-small">Email signup is temporarily unavailable.</p> : (
      <form
        className="space-y-4"
        onSubmit={(e) => { e.preventDefault(); void submit(verifying ? code : undefined); }}
      >
        {verifying ? (
          <Field label="Verification code">
            {(id) => <Input id={id} autoFocus disabled={busy} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))} />}
          </Field>
        ) : (
          <fieldset disabled={busy} className="space-y-4">
            <Field label="Name" hint="Optional">
              {(id) => <Input id={id} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <Field label={school ? "School email" : "Email"}>
              {(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            <Field label="Password" hint="At least 10 characters">
              {(id) => <Input id={id} type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />}
            </Field>
          </fieldset>
        )}
        {notice && <p role="status" className="text-small">{notice}</p>}
        <ErrorText error={err} />
        <Button type="submit" variant="primary" disabled={verifying && code.length !== 6} loading={busy} className="w-full">
          {verifying ? "Verify and create account" : "Create account"}
        </Button>
        {verifying && <div className="flex justify-between">
          <Button type="button" disabled={busy} onClick={() => { setVerifying(false); setCode(""); setNotice(""); setErr(null); }}>Change email</Button>
          <Button type="button" disabled={busy || resendIn > 0} onClick={() => void submit()}>{resendIn ? `Resend in ${resendIn}s` : "Resend code"}</Button>
        </div>}
      </form>)}
    </AuthLayout>
  );
}

export function ForgotForm({ available, contact }: { available: boolean; contact?: string }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <AuthLayout
      title="Reset your password"
      sub={available ? "The link expires in an hour." : undefined}
      footer={
        <Link href="/login" className="font-medium text-accent-text hover:underline">
          Back to sign in
        </Link>
      }
    >
      {!available ? (
        contact ? (
          <p className="text-body text-ink-2">
            Email{" "}
            <a className="font-medium text-accent-text underline" href={`mailto:${contact}?subject=${encodeURIComponent("Due Reminder password reset")}`}>{contact}</a>{" "}
            from the address you signed up with.
          </p>
        ) : (
          <p className="text-body text-ink-2">Password reset isn’t available.</p>
        )
      ) : sent ? (
        <p className="text-body text-ink-2">If an account exists for {email}, a reset link is on its way.</p>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await api("/api/auth/forgot", { method: "POST", json: { email } });
              setSent(true);
            } catch (e2) {
              setErr(e2);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Email">{(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <ErrorText error={err} />
          <Button type="submit" variant="primary" loading={busy} className="w-full">
            Email me a link
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetForm({ token }: { token: string | null }) {
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <AuthLayout title="Choose a new password" footer={<Link href="/login" className="font-medium text-accent-text hover:underline">Back to sign in</Link>}>
      {!token ? (
        <p className="text-body text-ink-2">This link is incomplete. Open it from the email again.</p>
      ) : done ? (
        <div className="space-y-4">
          <p className="text-body text-ink-2">Password changed. Other devices were signed out.</p>
          <Link href="/login" className={cn(buttonClass("primary"), "w-full")}>
            Sign in
          </Link>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await api("/api/auth/reset", { method: "POST", json: { token, password } });
              setDone(true);
            } catch (e2) {
              setErr(e2);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="New password" hint="At least 10 characters">
            {(id) => <Input id={id} type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <ErrorText error={err} />
          <Button type="submit" variant="primary" loading={busy} className="w-full">
            Save new password
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function VerifyEmail({ token }: { token: string | null }) {
  const [state, setState] = useState<"working" | "done" | "failed">(token ? "working" : "failed");
  const [err, setErr] = useState<unknown>(token ? null : "This link is incomplete. Open it from the email again.");
  const sent = useRef(false);
  useEffect(() => {
    // Once: the link is single-use.
    if (!token || sent.current) return;
    sent.current = true;
    api("/api/auth/verify", { method: "POST", json: { token } })
      .then(() => setState("done"))
      .catch((e) => {
        setErr(e);
        setState("failed");
      });
  }, [token]);
  return (
    <AuthLayout title={state === "done" ? "Email verified" : "Verify your email"} footer={<Link href="/today" className="font-medium text-accent-text hover:underline">Open Due Reminder</Link>}>
      {state === "working" && <p className="text-body text-ink-2">Checking the link…</p>}
      {state === "failed" && <ErrorText error={err} />}
    </AuthLayout>
  );
}
