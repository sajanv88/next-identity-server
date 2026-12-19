import type { MetadataRoute } from "next";
import { DOCS_PAGES, SITE_URL } from "@/content/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, priority: 1 },
    ...DOCS_PAGES.map((page) => ({ url: `${SITE_URL}${page.href}/`, priority: 0.8 })),
  ];
}
