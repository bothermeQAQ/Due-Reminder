import Link from "next/link";
import { redirect } from "next/navigation";
import { Bell, CalendarClock, ClipboardCheck, FileText, GitMerge, Globe, Mail, ShieldCheck, Sparkles } from "lucide-react";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { DemoButton } from "@/components/shell/DemoButton";
import { Logo } from "@/components/ui";

export const dynamic = "force-dynamic";

const SOURCES = [
  { icon: CalendarClock, tone: "bg-red-50 text-red-600", title: "Canvas", text: "Paste your Calendar Feed link once. Assignments, quizzes and exams sync automatically — no school approval needed." },
  { icon: ClipboardCheck, tone: "bg-teal-50 text-teal-600", title: "Gradescope", text: "Import your saved course page for release, due and late-due dates. No password, ever." },
  { icon: Mail, tone: "bg-amber-50 text-amber-600", title: "Gmail", text: "Read-only access finds extensions, cancellations and Canvas notifications. Or drop in .eml files." },
  { icon: FileText, tone: "bg-indigo-50 text-indigo-600", title: "Syllabus PDFs", text: "Text or scanned PDFs. Schedules, “Week 5”, “finals week” and TBD are understood — never guessed." },
  { icon: Globe, tone: "bg-slate-100 text-slate-600", title: "Course sites & GitHub", text: "Public course pages and repos are watched for changes. Tested on the DSC 190 repository." },
  { icon: Bell, tone: "bg-emerald-50 text-emerald-600", title: "Real reminders", text: "7 days to 1 hour before, overdue alerts and a daily digest — in-app, email or browser push, even with the tab closed." },
];

const STEPS = [
  { n: "1", title: "Connect your sources", text: "Canvas feed, Gmail, syllabi, course websites — whatever your classes use." },
  { n: "2", title: "Review what was found", text: "Every deadline shows the exact sentence it came from. Confirm, edit or skip." },
  { n: "3", title: "Stop checking five sites", text: "Duplicates are merged, changes are tracked, and you're reminded before things are due." },
];

export default async function Home() {
  const user = await currentUser(getDb()).catch(() => null);
  if (user) redirect("/dashboard");
  return (
    <main className="min-h-screen bg-white">
      <header className="sticky top-0 z-20 border-b border-slate-100 bg-white/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <Logo />
          <nav className="flex items-center gap-1.5 text-sm">
            <Link href="/login" className="rounded-lg px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100">
              Sign in
            </Link>
            <Link href="/signup" className="rounded-lg bg-slate-900 px-3.5 py-1.5 font-medium text-white hover:bg-slate-800">
              Get started
            </Link>
          </nav>
        </div>
      </header>

      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-gradient-to-b from-brand-50 via-white to-white" />
        <div className="relative mx-auto max-w-6xl px-4 pb-10 pt-14 text-center sm:px-6 sm:pt-20">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[12px] font-medium text-brand-700 shadow-card ring-1 ring-brand-100">
            <Sparkles className="h-3.5 w-3.5" /> Built for UCSD students · works with any Canvas school
          </span>
          <h1 className="mx-auto mt-5 max-w-3xl text-balance text-4xl font-semibold tracking-tight text-slate-900 sm:text-5xl">Every deadline. One place. No surprises.</h1>
          <p className="mx-auto mt-4 max-w-2xl text-[17px] leading-relaxed text-slate-600">
            Due Reminder pulls assignments and exams from Canvas, Gradescope, Gmail, syllabus PDFs and course websites, merges the duplicates, notices when a professor moves a deadline, and reminds you before anything is due.
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <DemoButton className="inline-flex h-11 items-center rounded-xl bg-brand-600 px-5 text-[15px] font-medium text-white shadow-sm hover:bg-brand-700 disabled:opacity-60" />
            <Link href="/signup" className="inline-flex h-11 items-center rounded-xl bg-white px-5 text-[15px] font-medium text-slate-800 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50">
              Create a free account
            </Link>
          </div>
          <p className="mt-3 text-[12px] text-slate-500">The demo is a private sandbox with fictional sample courses — no Canvas or Gmail account needed.</p>

          <div className="mx-auto mt-12 max-w-5xl overflow-hidden rounded-2xl bg-white shadow-[0_30px_80px_-20px_rgba(15,23,42,0.35)] ring-1 ring-slate-200">
            <div className="flex items-center gap-1.5 border-b border-slate-100 bg-slate-50 px-4 py-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-300" />
              <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-300" />
              <span className="ml-3 rounded-md bg-white px-3 py-0.5 text-[11px] text-slate-400 ring-1 ring-slate-200">Due Reminder — Dashboard (demo data)</span>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/screenshots/dashboard.png" alt="Due Reminder dashboard showing today's deadlines, upcoming work, exams and recent deadline changes" className="block w-full" />
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <div className="grid gap-6 sm:grid-cols-3">
          {STEPS.map((s) => (
            <div key={s.n}>
              <span className="grid h-8 w-8 place-items-center rounded-full bg-brand-600 text-[13px] font-semibold text-white">{s.n}</span>
              <h3 className="mt-3 text-[15px] font-semibold text-slate-900">{s.title}</h3>
              <p className="mt-1 text-[14px] leading-relaxed text-slate-600">{s.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="border-y border-slate-100 bg-slate-50/70">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Everywhere your deadlines hide</h2>
          <p className="mt-2 max-w-2xl text-[15px] text-slate-600">Each source keeps its evidence: the exact sentence, PDF page, email or Canvas link a deadline came from.</p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {SOURCES.map(({ icon: Icon, tone, title, text }) => (
              <div key={title} className="rounded-2xl bg-white p-5 shadow-card ring-1 ring-slate-200/70">
                <span className={`grid h-10 w-10 place-items-center rounded-xl ${tone}`}>
                  <Icon className="h-5 w-5" />
                </span>
                <h3 className="mt-3 text-[15px] font-semibold text-slate-900">{title}</h3>
                <p className="mt-1 text-[14px] leading-relaxed text-slate-600">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-6xl gap-8 px-4 py-16 sm:px-6 md:grid-cols-2">
        <div>
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-violet-50 text-violet-600">
            <GitMerge className="h-5 w-5" />
          </span>
          <h3 className="mt-3 text-lg font-semibold text-slate-900">Smart about changes</h3>
          <p className="mt-1 text-[15px] leading-relaxed text-slate-600">The same assignment from Canvas, Gradescope and an email becomes one task. When an instructor extends a deadline, you see old → new with the announcement quoted. When sources disagree, you decide.</p>
        </div>
        <div>
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-50 text-emerald-600">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <h3 className="mt-3 text-lg font-semibold text-slate-900">Private by design</h3>
          <p className="mt-1 text-[15px] leading-relaxed text-slate-600">Read-only access, tokens encrypted at rest, no school passwords, only filtered emails are read — and you can disconnect and delete everything at any time.</p>
        </div>
      </section>

      <footer className="border-t border-slate-100">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-[13px] text-slate-500 sm:px-6">
          <Logo size={22} />
          <span>Made for DSC 190 · Fall 2026</span>
        </div>
      </footer>
    </main>
  );
}
