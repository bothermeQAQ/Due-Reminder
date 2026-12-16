import type { Metadata } from "next";
import { z } from "zod";

export const storeURL = "https://apps.apple.com/app/id6842716182";
export const guidePath = "/guides/canvas-and-syllabus";
export const publicPages = {
  "/": {
    title: "Due Reminder · Student planner for Canvas, syllabi and GitHub",
    description: "Track assignments and exams from Canvas, syllabus PDFs, GitHub and public course sites. Compare changed deadlines with their sources. Free on the web, iPhone and iPad.",
  },
  [guidePath]: {
    title: "How to check Canvas deadlines against a syllabus · Due Reminder",
    description: "Compare your Canvas calendar with the syllabus and class announcements. Work through a changed deadline and download a free offline worksheet.",
  },
  "/support": {
    title: "Support · Due Reminder",
    description: "Get help with a Due Reminder account, a course import or a missing reminder.",
  },
  "/privacy": {
    title: "Privacy · Due Reminder",
    description: "What Due Reminder stores, how course material is processed, and how to export or delete your data.",
  },
} as const;

// Never derive canonical links from request headers, query parameters or a local build URL.
export function siteOrigin() {
  const url = URL.parse(process.env.APP_URL ?? "");
  return url?.protocol === "https:" && !url.username && !url.password
    ? url.origin : "https://due-reminder.onrender.com";
}

export function publicMetadata(path: keyof typeof publicPages): Metadata {
  const { title, description } = publicPages[path];
  const url = siteOrigin() + path;
  const images = [{ url: siteOrigin() + "/screenshots/landing/today-light.png", width: 1440, height: 900, alt: "Today's assignments in Due Reminder" }];
  return {
    title: { absolute: title }, description,
    robots: { index: true, follow: true },
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "Due Reminder", title, description, url, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export function appSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Due Reminder",
    url: siteOrigin() + "/",
    description: publicPages["/"].description,
    image: siteOrigin() + "/brand/due-reminder-512.png",
    downloadUrl: storeURL,
    applicationCategory: "EducationalApplication",
    operatingSystem: "iOS, iPadOS, Web",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  };
}

// Only an explicitly configured public address opens the optional, independent live session.
export function pilotContact() {
  const value = process.env.PILOT_CONTACT?.trim();
  return value && z.email().safeParse(value).success && !/[?#%&]/.test(value) ? value : null;
}
