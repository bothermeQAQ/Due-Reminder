import Link from "next/link";
import { Logo } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy" };

/** Linked from the app stores, the iPhone app and the landing page. Describes what the code does. */
export default function PrivacyPage() {
  const contact = process.env.PRIVACY_CONTACT?.trim();
  return (
    <div className="landing">
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
      </header>
      <main className="page-width max-w-[720px] pb-16 pt-6 text-body leading-relaxed text-ink-2 [&_h2]:mb-2 [&_h2]:mt-9 [&_h2]:text-[20px] [&_h2]:font-semibold [&_h2]:text-ink [&_li]:mt-1.5 [&_ul]:list-disc [&_ul]:pl-5">
        <h1 className="text-[34px] font-[650] leading-tight tracking-[-0.03em] text-ink">Privacy</h1>
        <p className="mt-2 text-small text-ink-3">Applies to the Due Reminder web app and iPhone and iPad apps. Last updated December 4, 2026.</p>
        <p className="mt-6">Due Reminder keeps your course deadlines in one list. It stores only what it needs for that, shows no ads, has no analytics or tracking, and never sells data.</p>

        <h2>What is stored</h2>
        <ul>
          <li><strong className="text-ink">Your account:</strong> email address, an optional name, your password as a salted scrypt hash (never the password itself), time zone, school and term dates.</li>
          <li><strong className="text-ink">Your tasks:</strong> titles, dates, courses, done status, and for each source a short quote of the sentence a date came from, with its link.</li>
          <li><strong className="text-ink">Connections you add:</strong> a Canvas calendar feed link or token, Google sign-in tokens for Gmail, and links to course websites or shared sheets. Feed links and tokens are encrypted (AES-256-GCM) and never shown back in full.</li>
          <li><strong className="text-ink">Imports:</strong> the file name, a fingerprint of the content and the items found. Uploaded files are read in memory and not kept.</li>
          <li><strong className="text-ink">Notifications:</strong> your reminder settings and the alerts Due Reminder showed you.</li>
        </ul>

        <h2>What is never asked for</h2>
        <p>Your school password, Duo or other two-factor codes, and your Gradescope password. Canvas is read through your private calendar feed or a read-only token.</p>

        <h2>Email</h2>
        <p>If you connect Gmail, access is read-only. The server searches only for course platforms and the course codes you choose. For matched messages, the server keeps identifying details such as the subject and sender, plus short evidence excerpts. Automatic Gmail sync uses built-in rules and does not send email text to an AI provider.</p>

        <h2>AI help</h2>
        <p>Off unless you turn it on in Settings, and only available if the server is set up with an AI provider. When on, the text of syllabi you import and course pages you follow may be sent to that provider to find dates. Manually uploaded or pasted email can also be sent for extraction when you enable both AI extraction and the separate email AI permission.</p>

        <h2>On your iPhone</h2>
        <ul>
          <li>Your sign-in is kept in the iOS Keychain on this device only.</li>
          <li>Reminders are scheduled by the phone itself from your tasks.</li>
          <li>The last pages you loaded are saved on the phone so the app works offline. They are deleted when you sign out.</li>
          <li>The app contains no third-party analytics or advertising code.</li>
        </ul>

        <h2>Your control</h2>
        <ul>
          <li>Export your data as JSON in Settings on the web.</li>
          <li>Disconnect any source; you choose whether its tasks stay.</li>
          <li>Delete your account in Settings on the web or the iPhone app. Your account, tasks, imports and connections are deleted, and Google access is revoked.</li>
          <li>Demo sessions use fictional courses and are deleted automatically.</li>
        </ul>

        <h2>Contact</h2>
        <p>{contact ? <>Questions about privacy: <a className="text-accent-text underline" href={`mailto:${contact}`}>{contact}</a>.</> : "Questions about privacy go to the team that runs this Due Reminder server."}</p>
      </main>
    </div>
  );
}
