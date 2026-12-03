import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { DemoButton } from "@/components/app/Auth";
import { SourceTree } from "@/components/landing/SourceTree";
import { SampleAgenda } from "@/components/landing/SampleAgenda";
import { ChangeLine } from "@/components/tasks/TaskLine";
import { Phones } from "@/components/landing/Previews";
import { Logo, buttonClass } from "@/components/ui";
import { SourceIcon } from "@/components/ui/SourceIcon";
import { currentUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";

export const dynamic = "force-dynamic";

const sources = [
  { name: "Canvas", icon: "canvas", summary: "Assignments, quizzes and exams from your calendar feed.", detail: "Paste a private Calendar Feed link once. Submission status requires an optional Canvas API token, if your school allows one." },
  { name: "Gradescope", icon: "gradescope", summary: "Course-linked assignments and submission receipts.", detail: "Items arrive through Canvas, Gmail receipts or a saved course page. Gradescope has no student API. Your Gradescope password stays with Gradescope." },
  { name: "Gmail", icon: "gmail", summary: "Extensions, cancellations and instructor updates.", detail: "Read-only access looks for course codes and known senders. A Google OAuth client is required on the server. Email text is read with built-in rules and is never sent to an AI service." },
  { name: "Syllabi", icon: "syllabus", summary: "Dates and exam weeks from text or scanned PDFs.", detail: "Review every item beside its source sentence. Relative dates use your term calendar, and unannounced dates stay open." },
  { name: "GitHub", icon: "github", summary: "Assignment dates published in public repositories.", detail: "Review the first import. Later checks can pick up a revised deadline and record the change." },
  { name: "Class posts", icon: "class_post", summary: "Deadline changes posted on Ed Discussion, Piazza or Teams.", detail: "With Gmail connected, Ed and Piazza notification emails are checked automatically and wait in Review, since forums carry student posts too. You can also paste a post with its original date." },
  { name: "Spreadsheets", icon: "schedule_table", summary: "Schedules shared as Google Sheets or Excel tables.", detail: "Link a Google Sheet shared as “Anyone with the link” and Due Reminder checks it for edits. You can also paste cells or upload a CSV or TSV. Each deadline keeps its source row." },
  { name: "Course sites", icon: "web", summary: "Schedules on professors’ public course pages.", detail: "Due Reminder checks the public page for edits. The time it fetched the page is kept separate from when a change was announced." },
];

export default async function Home() {
  const user = await currentUser(getDb()).catch(() => null);
  if (user) redirect("/today");
  return (
    <div className="landing">
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
        <nav className="hidden items-center gap-7 text-body text-ink-2 md:flex" aria-label="On this page">
          <a href="#agenda">Agenda</a><a href="#sources">Sources</a><a href="#privacy">Privacy</a>
        </nav>
        <nav aria-label="Account" className="ml-auto flex items-center gap-2 md:ml-0">
          <Link href="/login" className={buttonClass("ghost")}>Sign in</Link>
          <Link href="/signup" className={buttonClass("primary")}>Create account</Link>
        </nav>
      </header>
      <main>
        <div className="page-width">
          <section className="hero-intro">
            <div className="hero-copy">
              <h1>Stop chasing deadlines <span className="hero-phrase">across six tabs.</span></h1>
              <p>One list for assignments and exams from course platforms, class announcements and shared schedules. When a deadline moves, see who changed it.</p>
              <div className="hero-actions"><DemoButton variant="primary" /><span>No account needed</span></div>
            </div>
            <SourceTree />
          </section>
          <SampleAgenda />
          <section className="feature-section" aria-labelledby="changes-title">
            <div><h2 id="changes-title">One assignment.<br />Two different dates.</h2>
              <p>Canvas says Tuesday. Your professor gives you until Wednesday. Both dates stay with the assignment.</p>
              <p>When the new date is unclear, you decide in Review.</p>
            </div>
            <div className="evidence-example">
              <div className="flex flex-wrap items-baseline justify-between gap-2"><h3>Problem Set 5</h3><span className="text-meta text-ink-3">MGT 71</span></div>
              <div className="evidence-event"><SourceIcon source="canvas" small /><div><strong>Canvas feed</strong><p>Original deadline · Tue, Dec 1 at 5 PM</p></div></div>
              <div className="evidence-event"><SourceIcon source="gmail" small /><div><strong>Instructor email</strong><blockquote>“Please submit it by Wednesday, December 2 at 5 PM.”</blockquote><div className="mt-2"><ChangeLine before="Tue, Dec 1" after="Wed, Dec 2" /></div></div></div>
            </div>
          </section>
          <section id="sources" className="feature-section source-section">
            <div>
              <h2>Where your professors post.</h2>
            </div>
            <div className="source-ledger">
              {sources.map(s => (
                <details key={s.name} className="group">
                  <summary>
                    <SourceIcon source={s.icon} small />
                    <strong>{s.name}</strong><span>{s.summary}</span>
                    <ChevronDown size={15} className="text-ink-3 group-open:rotate-180" aria-hidden />
                  </summary>
                  <p>{s.detail}</p>
                </details>
              ))}
            </div>
          </section>
        </div>
        <section className="reminders-section">
          <div className="page-width feature-section">
            <div>
              <h2>Reminders after you close the tab.</h2>
              <p>Choose email, browser push or a morning digest. Completed tasks stop sending reminders.</p>
              <details className="mt-3 text-small text-ink-2"><summary className="cursor-pointer">How delivery works</summary><p className="mt-1">The server sends reminders. After downtime, it sends only the most recent missed reminder.</p></details>
            </div>
            <Phones />
          </div>
        </section>
        <section id="privacy" className="page-width privacy-section">
          <h2>Private by default.</h2>
          <dl>
            <div><dt>Read-only access</dt><dd>Feed links and tokens are encrypted. Your school password and Duo codes stay with your school.</dd></div>
            <div><dt>Gmail sync uses built-in rules</dt><dd>Automatic Gmail sync reads course-related messages without AI. AI extraction for email you upload or paste requires separate consent.</dd></div>
            <div><dt>Export or delete</dt><dd>Download your data as JSON. You can also delete your tasks or your account with confirmation in Settings.</dd></div>
          </dl>
        </section>
        <section className="page-width final-invitation">
          <div><h2>Start with your own courses.</h2><p>Connect a Canvas feed or bring in your first syllabus.</p></div>
          <Link href="/signup" className={buttonClass("primary")}>Create account</Link>
        </section>
      </main>
      <footer className="page-width flex flex-wrap items-center justify-between gap-3 pb-8 text-small text-ink-3">
        <span>Due Reminder</span><span>No tracking, no ads. <Link href="/privacy" className="underline-offset-2 hover:underline">Privacy</Link> · <Link href="/support" className="underline-offset-2 hover:underline">Support</Link></span>
      </footer>
    </div>
  );
}
