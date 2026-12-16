"use client";
/** Settings → Sign-in: the account email, the password, and Google / Apple. */
import { useEffect, useState, type ReactNode } from "react";
import { api, refreshAll, useApi } from "@/lib/api";
import { Button, ErrorText, Group, Input, StatusLine, useToast } from "@/components/ui";
import { AppleLogo, GoogleG, signInErrorMessage, startProvider } from "./ProviderButtons";

export interface SignInMethodsDTO {
  email: string;
  emailVerified: boolean;
  schoolEmailVerified?: boolean;
  password: boolean;
  identities: Array<{ provider: "google" | "apple"; email: string | null; isPrivateEmail: boolean }>;
  available: { google: boolean; apple: boolean; email: boolean };
}

const NAMES = { google: "Google", apple: "Apple" } as const;

function Row({ icon, label, detail, children }: { icon?: ReactNode; label: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2 last:border-0">
      {icon && <span className="flex h-5 w-5 items-center justify-center">{icon}</span>}
      <div className="min-w-0 flex-1">
        <p className="text-body text-ink">{label}</p>
        {detail && <div className="truncate text-small text-ink-3">{detail}</div>}
      </div>
      {children}
    </div>
  );
}

function PasswordForm() {
  const toast = useToast();
  const [pw, setPw] = useState({ current: "", next: "" });
  const [err, setErr] = useState<unknown>(null);
  return (
    <form
      className="space-y-2 py-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null);
        try {
          await api("/api/auth/password", { method: "POST", json: pw });
          setPw({ current: "", next: "" });
          toast("Password changed. Other devices were signed out.");
          window.location.assign("/login");
        } catch (e2) {
          setErr(e2);
        }
      }}
    >
      <div className="grid max-w-md gap-2 sm:grid-cols-2">
        <Input type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
        <Input type="password" autoComplete="new-password" placeholder="New password (10+ characters)" aria-label="New password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
      </div>
      <ErrorText error={err} />
      <Button type="submit" size="sm" disabled={!pw.current || pw.next.length < 10}>
        Change password
      </Button>
    </form>
  );
}

export function SignInMethods() {
  const toast = useToast();
  const { data, error, mutate } = useApi<SignInMethodsDTO>("/api/account/sign-in-methods");
  const [busy, setBusy] = useState<string | null>(null);

  // The result of a "Connect" round trip through Google or Apple.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const linked = q.get("linked");
    const failed = q.get("error");
    if (linked === "google" || linked === "apple") toast(`${NAMES[linked]} connected`);
    const msg = signInErrorMessage(failed);
    if (msg) toast.error(msg);
    if (linked || failed) window.history.replaceState(null, "", `${window.location.pathname}${window.location.hash}`);
  }, [toast]);

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await work();
      await mutate();
      if (key === "google" || key === "apple") void refreshAll();
      toast(done);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Group id="sign-in" title="Sign-in">
      {error && <ErrorText error={error} />}
      {data && (
        <div>
          <Row label={data.schoolEmailVerified ? "School email" : "Email"} detail={data.email}>
            {data.emailVerified ? (
              <StatusLine tone="ok">Verified</StatusLine>
            ) : (
              <>
                <StatusLine tone="off">Not verified</StatusLine>
                {data.available.email && (
                  <Button size="sm" loading={busy === "verify"} onClick={() => run("verify", () => api("/api/auth/verify/resend", { method: "POST" }), "Verification link sent")}>
                    Send link
                  </Button>
                )}
              </>
            )}
          </Row>
          {data.password ? (
            <div className="border-b border-line last:border-0">
              <p className="pt-2 text-body text-ink">Password</p>
              <PasswordForm />
            </div>
          ) : (
            data.available.email && (
              <Row label="Password">
                <Button size="sm" loading={busy === "password"} onClick={() => run("password", () => api("/api/auth/forgot", { method: "POST", json: { email: data.email } }), "Check your email for a link")}>
                  Set a password
                </Button>
              </Row>
            )
          )}
          {(["apple", "google"] as const).map((p) => {
            const linked = data.identities.find((i) => i.provider === p);
            if (!linked && !data.available[p]) return null;
            const icon = p === "google" ? <GoogleG className="h-[18px] w-[18px]" /> : <AppleLogo className="h-[17px] w-[17px] text-ink" />;
            return (
              <Row key={p} icon={icon} label={NAMES[p]} detail={linked ? (linked.isPrivateEmail ? "Hide My Email" : linked.email) : undefined}>
                {linked ? (
                  <Button size="sm" variant="ghost" loading={busy === p} onClick={() => run(p, () => api(`/api/account/sign-in-methods/${p}`, { method: "DELETE" }), `${NAMES[p]} removed`)}>
                    Remove
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => startProvider(p, "link")}>
                    Connect
                  </Button>
                )}
              </Row>
            );
          })}
        </div>
      )}
    </Group>
  );
}
