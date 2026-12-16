import Link from "next/link";
import { Logo, buttonClass } from "@/components/ui";
import { guidePath, pilotContact, publicMetadata } from "@/server/public-site";

export const dynamic = "force-dynamic";
export const generateMetadata = () => publicMetadata(guidePath);

export default function CanvasGuide() {
  const contact = pilotContact();
  return (
    <div className="landing">
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
        <Link className={buttonClass("secondary")} href="/#agenda">Try the sample</Link>
      </header>
      <main className="page-width pb-16 pt-7">
        <article className="mx-auto max-w-[680px] text-body leading-relaxed text-ink-2 [&_h2]:mb-3 [&_h2]:mt-9 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:leading-tight [&_h2]:text-ink [&_strong]:text-ink">
          <h1 className="text-[clamp(32px,4vw,46px)] font-[650] leading-[1.08] tracking-[-0.035em] text-ink">
            How to check Canvas deadlines <span className="hero-phrase">against a syllabus</span>
          </h1>
          <p className="mb-5 mt-4">Start with one assignment. Match the course, section and assignment name across Canvas, the syllabus and any later announcement. Keep the exact wording next to each date until you can explain the difference.</p>
          <a className={buttonClass("primary")} href="/deadline-check.html" download>Download the free worksheet</a>
          <p className="mt-2 text-small">Fill it out offline and print or save as PDF. No account needed.</p>

          <h2>Which deadline applies?</h2>
          <p>Suppose you see these three dates for Problem Set 5.</p>
          <dl className="mt-3 divide-y divide-line border-y border-line [&_div]:grid [&_div]:gap-1 [&_div]:py-3 sm:[&_div]:grid-cols-[10rem_1fr] [&_dt]:font-semibold [&_dt]:text-ink">
            <div><dt>Syllabus</dt><dd>Tuesday, December 1. No time listed.</dd></div>
            <div><dt>Canvas</dt><dd>Due December 1 at 5 PM. Available until December 4.</dd></div>
            <div><dt>Instructor post</dt><dd>“Section B can submit Problem Set 5 by Wednesday, December 2 at 5 PM without penalty.”</dd></div>
          </dl>
          <p className="mt-4">If you’re in Section B, keep the post with the December 2 deadline. For another section, plan for December 1 at 5 PM unless the instructor confirms an extension. December 4 is the closing date. It doesn’t establish that late work is penalty-free.</p>

          <h2>Bring both sources into Due Reminder on the web</h2>
          <ol className="list-decimal space-y-3 pl-5 marker:text-accent-text">
            <li>In Canvas, open <strong>Calendar</strong> and copy the <strong>Calendar Feed</strong> link ending in .ics. Keep it private. Anyone with that link can read the calendar.</li>
            <li>In Due Reminder, open <strong>Sources</strong>. Under Canvas, paste the link into <strong>Calendar Feed link</strong> and choose <strong>Connect</strong>.</li>
            <li>Open <strong>Review</strong> and choose <strong>Import deadlines</strong>. Upload the syllabus PDF or paste the schedule. Check the term, time zone and any dates flagged for review.</li>
            <li>For an extension, use <strong>Paste an announcement</strong> in Sources. Include the posting date if the instructor says “tomorrow” or “next Friday.” Check which section the change covers before relying on it.</li>
          </ol>

          <h2>What if an assignment is missing?</h2>
          <p>A calendar feed can only show events the course publishes there. Check the assignment page and the latest course schedule. Keep a week-only exam in that week until the instructor gives a day. A date without a time doesn’t imply midnight.</p>
          <p className="mt-4 text-small">Canvas guides on <a className="text-accent-text underline" href="https://community.instructure.com/en/instructure/kb/articles/662804-how-do-i-view-the-calendar-ical-feed-to-subscribe-to-an-external-calendar">calendar feeds</a> and <a className="text-accent-text underline" href="https://community.instructure.com/en/instructure/kb/articles/660663-what-is-the-difference-between-assignment-due-dates-and-availability-dates">due dates and availability</a>.</p>

          {contact && (
            <aside id="session" className="mt-9 rounded-panel bg-subtle px-5 pb-5 pt-1">
              <h2>Check one course together</h2>
              <p>A live, one-to-one session with the maker of Due Reminder costs <strong>US$15 for 20 minutes</strong>. Leave with a completed worksheet and questions to confirm with your instructor. The app and blank worksheet stay free.</p>
              <p className="mt-3">Use public or redacted material. Keep your password, calendar link and student records private. Emailing asks about availability and creates no booking or charge.</p>
              <a className="mt-4 inline-block font-medium text-accent-text underline underline-offset-4" href={`mailto:${contact}?subject=20-minute%20deadline%20check%20%28US%2415%29`}>Ask about a session</a>
            </aside>
          )}
          <footer className="mt-10 flex flex-wrap gap-5 border-t border-line pt-5 text-small text-accent-text">
            <Link className="underline" href="/#agenda">Explore a sample agenda</Link>
            <Link className="underline" href="/support">Support</Link>
            <Link className="underline" href="/privacy">Privacy</Link>
          </footer>
        </article>
      </main>
    </div>
  );
}
