import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { SourceTree } from "@/components/landing/SourceTree";
import { SampleAgenda } from "@/components/landing/SampleAgenda";
import { ChangeLine } from "@/components/tasks/TaskLine";
import { Phones } from "@/components/landing/Previews";
import { Logo, buttonClass } from "@/components/ui";
import { SourceIcon } from "@/components/ui/SourceIcon";
import { currentUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { googleOAuthConfig } from "@/server/adapters/gmail";
import { pushConfigured } from "@/server/notifications/channels";
import { webSignup } from "@/server/auth/web-signup";
import { appSchema, guidePath, pilotContact, publicMetadata, storeURL } from "@/server/public-site";

export const dynamic = "force-dynamic";
export const generateMetadata = () => publicMetadata("/");

const sources = [
  { name: "Canvas", icon: "canvas", summary: "Assignments, quizzes and exams from your calendar feed.", detail: "Paste your private Calendar Feed link once. It keeps syncing." },
  { name: "Gradescope", icon: "gradescope", summary: "Course-linked assignments and submission receipts.", detail: "Through Canvas, or import a saved course page." },
  { name: "Gmail", icon: "gmail", summary: "Extensions, cancellations and instructor updates.", detail: "Read-only. Only mail from course platforms and your course codes." },
  { name: "Syllabi", icon: "syllabus", summary: "Dates and exam weeks from text or scanned PDFs.", detail: "Each date is shown beside the sentence it came from." },
  { name: "GitHub", icon: "github", summary: "Assignment dates published in public repositories.", detail: "Revised deadlines are picked up and recorded." },
  { name: "Class posts", icon: "class_post", summary: "Deadline changes posted on Ed Discussion, Piazza or Teams.", detail: "Paste a post with the day it was posted." },
  { name: "Spreadsheets", icon: "schedule_table", summary: "Schedules shared as Google Sheets or Excel tables.", detail: "Link a shared Google Sheet, or import a CSV." },
  { name: "Course sites", icon: "web", summary: "Schedules on professors’ public course pages.", detail: "Public pages are checked for edits." },
];

export default async function Home() {
  const user = await currentUser(getDb()).catch(() => null);
  if (user) redirect("/today");
  // Promise only what this server can do.
  const gmail = !!googleOAuthConfig();
  const shown = sources.filter((s) => s.icon !== "gmail" || gmail);
  const { mail, available } = webSignup();
  const channels = [mail && "email", pushConfigured() && "browser push"].filter(Boolean);
  return (
    <div className="landing">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(appSchema()).replace(/</g, "\\u003c") }} />
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
        <nav className="hidden items-center gap-7 text-body text-ink-2 md:flex" aria-label="On this page">
          <a href="#agenda">Agenda</a><a href="#sources">Sources</a><a href="#privacy">Privacy</a>
        </nav>
        <nav aria-label="Account" className="ml-auto flex items-center gap-2 md:ml-0">
          <Link href="/login" className={buttonClass("ghost")}>Sign in</Link>
          {available && <Link href="/signup" className={buttonClass("primary")}>Create account</Link>}
        </nav>
      </header>
      <main>
        <div className="page-width">
          <section className="hero-intro">
            <div className="hero-copy">
              <h1>Stop chasing deadlines <span className="hero-phrase">across six tabs.</span></h1>
              <p>Due Reminder is a free student planner for the web, iPhone and iPad. Keep assignments and exams from Canvas, syllabus PDFs, GitHub and course sites together. When a date changes, check the original source.</p>
              <div className="hero-actions">
                <a className={buttonClass("primary")} href="#agenda">Try the sample</a>
                <a className={buttonClass("secondary")} href={storeURL}>Get the iPhone and iPad app</a>
              </div>
            </div>
            <SourceTree />
          </section>
          <SampleAgenda />
          <section className="feature-section" aria-labelledby="changes-title">
            <div><h2 id="changes-title">One assignment.<br />Two different dates.</h2>
              <p>Canvas says Tuesday. Your professor gives you until Wednesday. Both dates stay with the assignment.</p>
              <p>When the new date is unclear, you decide in Review.</p>
              <p><Link className="text-accent-text underline underline-offset-4" href={guidePath}>How to check Canvas deadlines against a syllabus</Link></p>
              {pilotContact() && <p><Link className="text-accent-text underline underline-offset-4" href={guidePath + "#session"}>One-to-one deadline check · US$15</Link></p>}
            </div>
            <div className="evidence-example">
              <div className="flex flex-wrap items-baseline justify-between gap-2"><h3>Problem Set 5</h3><span className="text-meta text-ink-3">MGT 71</span></div>
              <div className="evidence-event"><SourceIcon source="canvas" small /><div><strong>Canvas feed</strong><p>Original deadline · Tue, Dec 1 at 5 PM</p></div></div>
              <div className="evidence-event"><SourceIcon source={gmail ? "gmail" : "email_text"} small /><div><strong>Instructor email</strong><blockquote>“Please submit it by Wednesday, December 2 at 5 PM.”</blockquote><div className="mt-2"><ChangeLine before="Tue, Dec 1" after="Wed, Dec 2" /></div></div></div>
            </div>
          </section>
          <section id="sources" className="feature-section source-section">
            <div>
              <h2>Where your professors post.</h2>
            </div>
            <div className="source-ledger">
              {shown.map(s => (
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
              <p>{channels.length ? `Get reminders by ${channels.join(" or ")} or choose a morning digest.` : "On iPhone, they arrive with the app closed."} Completed tasks stop sending reminders.</p>
            </div>
            <Phones />
          </div>
        </section>
        <section id="privacy" className="page-width privacy-section">
          <h2>Private by default.</h2>
          <dl>
            <div><dt>Read-only access</dt><dd>Feed links and tokens are encrypted. Your school password and Duo codes stay with your school.</dd></div>
            <div><dt>No tracking</dt><dd>No ads, no analytics, and your data is never sold.</dd></div>
            <div><dt>Export or delete</dt><dd>Export your data or delete your account at any time.</dd></div>
          </dl>
        </section>
        <section className="page-width final-invitation">
          <div><h2>Start with your own courses.</h2><p>{available ? "Connect a Canvas feed or bring in your first syllabus." : "Compare your Canvas dates with a syllabus offline."}</p></div>
          {available
            ? <Link href="/signup" className={buttonClass("primary")}>Create account</Link>
            : <Link href={guidePath} className={buttonClass("primary")}>Get the free worksheet</Link>}
        </section>
      </main>
      <footer className="page-width flex flex-wrap items-center justify-between gap-3 pb-8 text-small text-ink-3">
        <span>Due Reminder</span><span>No tracking, no ads. <Link href="/privacy" className="underline-offset-2 hover:underline">Privacy</Link> · <Link href="/support" className="underline-offset-2 hover:underline">Support</Link></span>
      </footer>
    </div>
  );
}
