import Link from "next/link";
import { redirect } from "next/navigation";
import { CalendarClock, FileText, GitBranch, Mail, ShieldCheck, Bell, Layers } from "lucide-react";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { DemoButton } from "@/components/shell/DemoButton";

export const dynamic = "force-dynamic";

const FEATURES = [
  { icon: CalendarClock, title: "Canvas", text: "Paste your Canvas Calendar Feed URL — assignments, quizzes and exams sync automatically. REST API supported where your school allows tokens." },
  { icon: Layers, title: "Gradescope", text: "Import your saved Gradescope course page for release, due and late-due dates — no password required." },
  { icon: Mail, title: "Gmail", text: "Read-only Gmail access finds extensions, cancellations and Canvas/Gradescope notifications. Or upload .eml files." },
  { icon: FileText, title: "Syllabus PDFs", text: "Text or scanned PDFs: homework, exams, projects, “Week 5”, “Finals week”, TBD — reviewed before import." },
  { icon: GitBranch, title: "Course sites & GitHub", text: "Public course pages and repos are monitored for changes (tested on the DSC 190 repository)." },
  { icon: Bell, title: "Real reminders", text: "7 days → 1 hour before, overdue alerts, daily digest, deadline-change alerts — in-app, email or browser push, even when the page is closed." },
];

export default async function Home() {
  const user = await currentUser(getDb()).catch(() => null);
  if (user) redirect("/dashboard");
  return (
    <main className="min-h-screen bg-white">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
        <span className="flex items-center gap-2 font-semibold">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-blue-600 text-white">D</span> Due Reminder
        </span>
        <nav className="flex gap-2 text-sm">
          <Link href="/login" className="rounded-md px-3 py-1.5 text-slate-700 hover:bg-slate-100">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-md bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-800">
            Create account
          </Link>
        </nav>
      </header>
      <section className="mx-auto max-w-5xl px-4 pb-10 pt-12">
        <h1 className="max-w-3xl text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">Every deadline from Canvas, Gradescope, Gmail and your syllabi — in one place.</h1>
        <p className="mt-4 max-w-2xl text-base text-slate-600">
          Due Reminder collects your assignments and exams automatically, merges duplicates across platforms, notices when a professor moves a deadline, and reminds you before things are due. Built for UCSD students; works with any Canvas school.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <DemoButton />
          <Link href="/signup" className="inline-flex h-10 items-center rounded-md border border-slate-300 px-4 text-sm font-medium text-slate-800 hover:bg-slate-50">
            Create a free account
          </Link>
        </div>
        <p className="mt-3 text-xs text-slate-500">The demo is a private sandbox with fictional sample courses — no Canvas or Gmail account needed.</p>
      </section>
      <section className="mx-auto grid max-w-5xl gap-4 px-4 pb-16 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, text }) => (
          <div key={title} className="rounded-lg border border-slate-200 p-4">
            <Icon className="h-5 w-5 text-blue-600" />
            <h2 className="mt-2 text-sm font-semibold">{title}</h2>
            <p className="mt-1 text-sm text-slate-600">{text}</p>
          </div>
        ))}
        <div className="rounded-lg border border-slate-200 p-4 sm:col-span-2 lg:col-span-3">
          <ShieldCheck className="h-5 w-5 text-green-600" />
          <h2 className="mt-2 text-sm font-semibold">Privacy first</h2>
          <p className="mt-1 text-sm text-slate-600">Read-only access, tokens encrypted at rest, no school passwords, only filtered emails are read, and you can disconnect and delete everything at any time.</p>
        </div>
      </section>
    </main>
  );
}
