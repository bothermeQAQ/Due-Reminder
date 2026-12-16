import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import { THEME_SCRIPT } from "@/lib/theme-bootstrap";
import "./globals.css";

const ui = localFont({
  src: "../../node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-standard-normal.woff2",
  weight: "100 1000",
  variable: "--ui-font",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "Due Reminder", template: "%s · Due Reminder" },
  description: "Track assignments and exams across your courses, review changed dates, and get reminders before work is due.",
  applicationName: "Due Reminder",
  // Only the pages in the public site opt in. Account and token pages stay out of search.
  robots: { index: false, follow: false },
  icons: { icon: { url: "/icon.svg", sizes: "any", type: "image/svg+xml" }, apple: "/brand/due-reminder-192.png" },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FFFFFF",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={ui.variable} suppressHydrationWarning>
      <body>
        <Script id="theme" strategy="beforeInteractive">
          {THEME_SCRIPT}
        </Script>
        {children}
      </body>
    </html>
  );
}
