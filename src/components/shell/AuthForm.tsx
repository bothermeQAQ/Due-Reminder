"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { Button, ErrorText, Input, Label } from "@/components/ui";
import { DemoButton } from "./DemoButton";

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
    <main className="grid min-h-screen place-items-center bg-slate-50 px-4">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-6 flex items-center justify-center gap-2 font-semibold">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-blue-600 text-white">D</span> Due Reminder
        </Link>
        <form onSubmit={submit} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h1 className="text-lg font-semibold">{mode === "login" ? "Sign in" : "Create your account"}</h1>
          {mode === "signup" && (
            <div>
              <Label htmlFor="name">Name (optional)</Label>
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
          <Button type="submit" variant="primary" className="w-full" loading={busy}>
            {mode === "login" ? "Sign in" : "Create account"}
          </Button>
          <p className="text-center text-sm text-slate-600">
            {mode === "login" ? (
              <>
                No account? <Link href="/signup" className="text-blue-700 hover:underline">Create one</Link>
              </>
            ) : (
              <>
                Have an account? <Link href="/login" className="text-blue-700 hover:underline">Sign in</Link>
              </>
            )}
          </p>
        </form>
        <div className="mt-4 text-center">
          <DemoButton className="text-sm text-blue-700 hover:underline" />
        </div>
      </div>
    </main>
  );
}
