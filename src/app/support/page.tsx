import Link from "next/link";
import { Logo } from "@/components/ui";
import { guidePath, publicMetadata } from "@/server/public-site";

export const generateMetadata = () => publicMetadata("/support");
export const dynamic = "force-dynamic";

export default function SupportPage() {
  const contact = process.env.PRIVACY_CONTACT?.trim() || "bothermeqaq@gmail.com";
  return (
    <div className="landing">
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
      </header>
      <main className="page-width max-w-[720px] space-y-5 py-8 text-body leading-relaxed text-ink-2">
        <h1 className="workspace-title text-ink">Due Reminder support</h1>
        <p><Link href={guidePath} className="underline">How to check Canvas deadlines against a syllabus</Link></p>
        <p>For help with your account, an import or a reminder, email <a className="underline" href={`mailto:${contact}`}>{contact}</a>. Include your device, the source involved and what you expected to happen. Keep passwords, private calendar links and student records out of your message.</p>
        <h2 id="class-chats" className="scroll-mt-6 text-section font-semibold text-ink">Class chats</h2>
        <p><a className="underline" href={`mailto:${contact}?subject=${encodeURIComponent("Class chat request")}`}>Request a chat</a> with your school, course code and term.</p>
        <p>To appeal a decision, choose Contact moderators in that chat. If you can’t, <a className="underline" href={`mailto:${contact}?subject=${encodeURIComponent("Class chat appeal")}`}>email your appeal</a>.</p>
        <p>To remove your account and its data, open Settings and choose Delete account.</p>
        <Link href="/privacy" className="underline">Privacy policy</Link>
      </main>
    </div>
  );
}
