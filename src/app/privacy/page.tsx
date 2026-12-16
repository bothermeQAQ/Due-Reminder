import Link from "next/link";
import { Logo } from "@/components/ui";
import { publicMetadata } from "@/server/public-site";

export const dynamic = "force-dynamic";
export const generateMetadata = () => publicMetadata("/privacy");

/** Linked from the app stores, the iPhone app and the landing page. Describes what the code does. */
export default function PrivacyPage() {
  const contact = process.env.PRIVACY_CONTACT?.trim() || "bothermeqaq@gmail.com";
  return (
    <div className="landing">
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
      </header>
      <main className="page-width max-w-[720px] pb-16 pt-6 text-body leading-relaxed text-ink-2 [&_h2]:mb-2 [&_h2]:mt-9 [&_h2]:text-[20px] [&_h2]:font-semibold [&_h2]:text-ink [&_li]:mt-1.5 [&_ul]:list-disc [&_ul]:pl-5">
        <h1 className="text-[34px] font-[650] leading-tight tracking-[-0.03em] text-ink">Privacy</h1>
        <p className="mt-2 text-small text-ink-3">Applies to the Due Reminder web app and iPhone and iPad apps. Last updated December 16, 2026.</p>
        <p className="mt-6">Due Reminder keeps your course deadlines in one list. It stores only what it needs for that, shows no ads, has no analytics or tracking, and never sells data.</p>

        <h2>What is stored</h2>
        <ul>
          <li><strong className="text-ink">Your account:</strong> email address, an optional name, your password as a salted scrypt hash (never the password itself), whether your email is verified, time zone, school and term dates.</li>
          <li><strong className="text-ink">Apple or Google sign-in:</strong> the provider’s ID for your account and the email it shares (with Apple, possibly a private relay address), plus your name from Apple the first time. For Apple we also keep an encrypted token used only to revoke access.</li>
          <li><strong className="text-ink">Your tasks:</strong> titles, notes, dates, courses, completion and change history, review decisions, and for each source a short quote of the sentence a date came from, with its link.</li>
          <li><strong className="text-ink">Connections you add:</strong> a Canvas calendar feed link or Canvas access tokens, Google tokens for Gmail, and links to course websites or shared sheets. Feed links and tokens are encrypted (AES-256-GCM) and never shown back in full.</li>
          <li><strong className="text-ink">Imports:</strong> the file name, a fingerprint of the content and the items found. Uploaded files are read in memory and not kept.</li>
          <li><strong className="text-ink">Notifications:</strong> your preferences, alerts and delivery results. If you enable browser push, we store the subscription endpoint and keys. Native reminders are local and use no push token.</li>
        </ul>

        <h2>Where your information goes</h2>
        <p>The app sends account and course data to the Due Reminder service hosted on Render. Its PostgreSQL database stores your workspace. The service contacts the course sites you connect, including Canvas, GitHub and Google, to retrieve the sources you select. Website and shared sheet addresses are stored with your connections. Public course pages, document versions and extracted deadlines can be reused by other subscribers. Uploaded files, private imports, email and personal task decisions stay outside that shared store.</p>
        <p>We use your email domain to check school signup eligibility and compare email aliases to prevent duplicate accounts. School email verification confirms access to the mailbox. We don’t check enrollment.</p>
        <p>If you continue with Apple or Google, that provider confirms who you are; it is not told what you do in Due Reminder. Registration codes and verification, password reset, security and reminder emails go through our email provider. Browser notifications use your browser’s push service. To operate the service and limit abuse, we keep session and browser details, extraction timings, sync and delivery errors, and short-lived request counters keyed by network address, account or email.</p>

        <h2>What is never asked for</h2>
        <p>Your school password, Duo or other two-factor codes, and your Gradescope password. Canvas is read through your private calendar feed or, where your school allows it, Sign in with Canvas, which is read-only and excludes grades, submissions and messages.</p>

        <h2>Email</h2>
        <p>Reminder emails may include course names, tasks and dates. You can choose a verified address associated with your account. If the address is no longer linked, delivery to it stops.</p>
        <p>If you connect Gmail, access is read-only. The server searches only for course platforms and the course codes you choose. For matched messages, the server keeps identifying details such as the subject and sender, plus short evidence excerpts. Automatic Gmail sync uses built-in rules and does not send email text to an AI provider.</p>

        <h2>AI help</h2>
        <p>AI extraction is optional and off by default. With your permission in Settings, Due Reminder sends its third-party AI service text from syllabi you import and public course pages or GitHub sources you follow, together with course, term, time zone and date context, to identify deadlines. A separate permission covers the subject and text of emails you paste or upload. The AI service returns deadlines with supporting excerpts. Due Reminder checks each against the source before adding it, and leaves unclear ones for you to review.</p>
        <p>Turn off AI extraction or email permission in Settings to stop future transfers, including retries. This cannot recall a request already sent. The AI service processes inputs and responses under a data processing agreement and may log them temporarily for safety, security or legal purposes. Processing may occur in countries where the service or its agents operate.</p>

        <h2>On your iPhone</h2>
        <ul>
          <li>Your sign-in is kept in the iOS Keychain on this device only.</li>
          <li>Reminders are scheduled by the phone itself from your tasks.</li>
          <li>The last pages you loaded are saved on the phone so the app works offline. They are deleted when you sign out.</li>
          <li>The app contains no third-party analytics or advertising code.</li>
        </ul>

        <h2>Your control</h2>
        <ul>
          <li>Export your data as JSON in Settings on the web or in More → Settings on iPhone and iPad. The export lists your sign-in methods and omits sign-in tokens and saved Canvas, Google and Apple credentials. It includes course and shared document addresses you added.</li>
          <li>Remove Apple or Google sign-in in Settings, as long as another way to sign in remains.</li>
          <li>When you disconnect a source, you choose whether its tasks stay. Disconnecting Canvas sign-in revokes its access.</li>
          <li>Delete your account in Settings on the web or the iPhone app. This deletes your live account, sessions, tasks, notes, private imports and extraction records, subscriptions and saved credentials. We request revocation of connected Gmail, Canvas and Apple access. You can also revoke it in your Google or Apple account.</li>
          <li>Demo sessions use fictional courses and are deleted automatically.</li>
        </ul>

        <h2>Retention</h2>
        <p>Your workspace stays in the live database until you remove data or delete your account. Scheduled cleanup removes private AI readings and failed readings older than 30 days. Review items and saved tasks remain in your workspace. Public course material can remain for other subscribers after you disconnect or delete your account. Account deletion does not rewrite earlier backups, provider logs or exports you saved. Backup and hosting log retention depend on the deployment.</p>

        <h2>Contact</h2>
        <p>For privacy questions, email <a className="text-accent-text underline" href={`mailto:${contact}`}>{contact}</a>.</p>
      </main>
    </div>
  );
}
