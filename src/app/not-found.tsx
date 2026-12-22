import type { Metadata } from "next";
import Link from "next/link";
import { LinkButton, Logo } from "@/components/ui";

export const metadata: Metadata = { title: "Page not found" };

/** Any address without a page. "/" takes a signed-in student to Today. */
export default function NotFound() {
  return (
    <div className="landing">
      <header className="site-header page-width">
        <Link href="/" aria-label="Due Reminder home"><Logo size={31} /></Link>
      </header>
      <main className="page-width max-w-[720px] space-y-5 py-8">
        <h1 className="workspace-title text-ink">Page not found</h1>
        <LinkButton href="/" variant="primary">Home</LinkButton>
      </main>
    </div>
  );
}
