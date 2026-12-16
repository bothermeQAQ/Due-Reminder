import type { MetadataRoute } from "next";
import { publicPages, siteOrigin } from "@/server/public-site";

export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  return Object.keys(publicPages).map(path => ({ url: siteOrigin() + path }));
}
