import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getDb } from "@/server/db/client";
import { currentUser } from "@/server/auth/session";
import { DemoButton } from "@/components/app/Auth";
import { Logo, buttonClass } from "@/components/ui";

export const dynamic = "force-dynamic";

const SOURCES: Array<{ name: string; how: string; limits: string }> = [
  { name: "Canvas", how: "Paste your Calendar Feed link once; assignments, quizzes and exam events sync in the background.", limits: "No school approval needed. Submission status needs the optional Canvas API token, if your school allows one." },
  { name: "Gradescope", how: "Arrives through Canvas when your course links it, through Gmail receipts, or from your saved course page.", limits: "Gradescope has no student API, and Due Reminder never asks for your password." },
  { name: "Gmail", how: "Read-only. Finds extensions, cancellations and platform notifications from your course codes and known senders.", limits: "Needs a Google OAuth client on the server. Email text is parsed locally, never sent to an AI service." },
  { name: "Syllabi", how: "Text and scanned PDFs. “Week 5”, “finals week” and ranges become dates from your term calendar.", limits: "Every item is shown with the sentence it came from; nothing is added before you confirm. Unknown dates stay “to be announced”." },
  { name: "Course sites", how: "Public course pages and GitHub repositories are checked for changes.", limits: "Only public pages. A page’s fetch time is never mistaken for when a deadline was announced." },
];

function Shot({ light, dark, alt, width, height, className }: { light: string; dark: string; alt: string; width: number; height: number; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-panel border border-line bg-surface ${className ?? ""}`}>
      <Image src={light} alt={alt} width={width} height={height} className="block h-auto w-full dark:hidden" priority />
      <Image src={dark} alt={alt} width={width} height={height} className="hidden h-auto w-full dark:block" />
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="border-t border-line py-14 md:py-20">
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <h2 className="font-serif text-[26px] font-semibold leading-tight text-ink md:text-[30px]">{title}</h2>
          <div className="mt-4 space-y-3 text-body-lg text-ink-2">{children}</div>
        </div>
        {aside && <div className="min-w-0">{aside}</div>}
      </div>
    </section>
  );
}

export default async function Home() {
  const user = await currentUser(getDb()).catch(() => null);
  if (user) redirect("/today");
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="mx-auto flex max-w-[1120px] items-center justify-between px-5 py-5 sm:px-8">
        <Logo />
        <nav className="flex items-center gap-1">
          <Link href="/login" className={buttonClass("ghost")}>
            Sign in
          </Link>
          <Link href="/signup" className={buttonClass("secondary")}>
            Create account
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-[1120px] px-5 sm:px-8">
        <section className="pb-14 pt-10 md:pb-20 md:pt-16">
          <h1 className="max-w-[760px] font-serif text-[34px] font-semibold leading-[1.12] tracking-[-0.015em] text-ink md:text-[48px]">Every deadline from every course, in one calm list.</h1>
          <p className="mt-5 max-w-[620px] text-[17px] leading-relaxed text-ink-2">
            Due Reminder collects assignments and exams from Canvas, Gradescope, Gmail, syllabi and course websites, merges the duplicates, notices when a deadline moves, and reminds you before anything is due.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <DemoButton variant="primary" />
            <Link href="/signup" className={buttonClass("secondary")}>
              Create an account
            </Link>
          </div>
          <p className="mt-4 text-small text-ink-3">The demo uses fictional sample courses and is deleted after a few hours.</p>
          <Shot className="mt-12" light="/screenshots/landing/today-light.png" dark="/screenshots/landing/today-dark.png" alt="The Today view: overdue items, today’s deadlines, the next seven days, and upcoming exams in the margin." width={1440} height={900} />
        </section>

        <Section
          title="Where the deadlines come from"
          aside={
            <dl className="divide-y divide-line border-y border-line">
              {SOURCES.map((s) => (
                <div key={s.name} className="grid gap-1 py-4 sm:grid-cols-[120px_1fr] sm:gap-6">
                  <dt className="text-body font-semibold text-ink">{s.name}</dt>
                  <dd>
                    <p className="text-body text-ink-2">{s.how}</p>
                    <p className="mt-1 text-small text-ink-3">{s.limits}</p>
                  </dd>
                </div>
              ))}
            </dl>
          }
        >
          <p>Each source says in plain words whether it is working — “synced 4 minutes ago”, “needs you to sign in again”, “import only”. Nothing is shown as connected unless the last sync actually worked.</p>
          <p>When two sources describe the same assignment, they become one task, with each source’s evidence kept underneath.</p>
        </Section>

        <Section
          title="When a deadline moves, you see it"
          aside={<Shot light="/screenshots/landing/inspector-light.png" dark="/screenshots/landing/inspector-dark.png" alt="A task’s details: due date, late deadline, reminders, and the evidence from each source." width={1440} height={900} />}
        >
          <p>An extension email, a changed Canvas date or an edited course page updates the task and leaves a note on it: “Moved from Fri Dec 4”. The history shows what changed, when, and which source said so.</p>
          <p>If two sources disagree and neither is clearly newer, Due Reminder asks you instead of guessing.</p>
        </Section>

        <Section
          title="Reminders that arrive with the app closed"
          aside={
            <div className="grid grid-cols-2 gap-4 sm:gap-6">
              <Shot light="/screenshots/landing/mobile-today-light.png" dark="/screenshots/landing/mobile-today-dark.png" alt="Today on a phone." width={390} height={844} />
              <Shot light="/screenshots/landing/mobile-calendar-light.png" dark="/screenshots/landing/mobile-calendar-dark.png" alt="The month calendar on a phone, with the selected day’s deadlines below." width={390} height={844} />
            </div>
          }
        >
          <p>The server sends reminders a week, three days, a day, twelve hours and an hour before — by email, browser push, or both — plus an optional morning digest. Courses and single tasks can have their own timing.</p>
          <p>Only the most recent reminder is sent after downtime, so you never get a burst of stale ones. Completing a task cancels its remaining reminders.</p>
          <p className="text-small text-ink-3">Reminders depend on the Due Reminder server running. On a laptop, nothing can be sent while it sleeps; missed reminders go out once it wakes.</p>
        </Section>

        <Section title="Your data stays yours">
          <p>Read-only access everywhere. Feed links and tokens are encrypted. Only course-related email is read, and its text never goes to an AI service. Export everything as JSON, or delete it all, at any time.</p>
          <p>No school password, no Duo codes, no scraping behind a login.</p>
        </Section>
      </main>

      <footer className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-8 text-small text-ink-3 sm:px-8">
        <span>Due Reminder — a student project, made at UC San Diego. Works with any Canvas school.</span>
        <span>No tracking, no ads.</span>
      </footer>
    </div>
  );
}
