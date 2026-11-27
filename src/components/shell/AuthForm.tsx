"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { Button, ErrorText, Input, Label, Logo } from "@/components/ui";
import { DemoButton } from "./DemoButton";

const POINTS = ["Canvas, Gradescope, Gmail, syllabi and course sites in one list", "Duplicates merged, deadline changes tracked with evidence", "Reminders by email or push — even with the tab closed"];

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await api(mode === "login" ? "/api/auth/login" : "/api/auth/signup", { method: "POST", json: mode === "login" ? { email, password } : { email, password, name: name || undefined, timezone } });
      router.push("/dashboard");
      router.refresh();
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  };
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <aside className="relative hidden overflow-hidden bg-gradient-to-br from-brand-600 via-brand-700 to-indigo-900 p-12 text-white lg:flex lg:flex-col">
        <Link href="/" className="inline-flex items-center gap-2 text-lg font-semibold">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-white/15">
            <CheckCircle2 className="h-5 w-5" />
          </span>
          Due Reminder
        </Link>
        <div className="my-auto max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">Stop checking five websites for what&apos;s due.</h2>
          <ul className="mt-8 space-y-4">
            {POINTS.map((p) => (
              <li key={p} className="flex gap-3 text-[15px] text-white/90">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-white/70" />
                {p}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-[13px] text-white/60">Read-only access · tokens encrypted · delete everything anytime</p>
        <div className="pointer-events-none absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-white/10 blur-2xl" />
      </aside>
      <div className="flex items-center justify-center bg-[#f6f7fb] px-4 py-12">
        <div className="w-full max-w-sm">
          <Link href="/" className="mb-8 flex justify-center lg:hidden">
            <Logo />
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{mode === "login" ? "Welcome back" : "Create your account"}</h1>
          <p className="mt-1 text-[14px] text-slate-500">{mode === "login" ? "Sign in to see what's due." : "Free, private, and takes a minute."}</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            {mode === "signup" && (
              <div>
                <Label htmlFor="name" hint="(optional)">
                  Name
                </Label>
                <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              </div>
            )}
            <div>
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
            </div>
            <div>
              <Label htmlFor="password" hint={mode === "signup" ? "(10+ characters)" : undefined}>
                Password
              </Label>
              <Input id="password" type="password" required minLength={mode === "signup" ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} />
            </div>
            <ErrorText error={err} />
            <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
              {mode === "login" ? "Sign in" : "Create account"}
            </Button>
          </form>
          <p className="mt-5 text-center text-[14px] text-slate-600">
            {mode === "login" ? (
              <>
                New here?{" "}
                <Link href="/signup" className="font-medium text-brand-600 hover:underline">
                  Create an account
                </Link>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <Link href="/login" className="font-medium text-brand-600 hover:underline">
                  Sign in
                </Link>
              </>
            )}
          </p>
          <div className="mt-6 border-t border-slate-200 pt-5 text-center">
            <p className="mb-2 text-[13px] text-slate-500">Just looking?</p>
            <DemoButton className="inline-flex h-10 items-center rounded-xl bg-white px-4 text-[14px] font-medium text-slate-800 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50 disabled:opacity-60" />
          </div>
        </div>
      </div>
    </main>
  );
}
