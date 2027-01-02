import type { MetadataRoute } from "next";
import { getPosts } from "@/content/blog/posts";
import { absolute, postPath } from "@/content/blog/urls";
import { BLOG_PATH, DOCS_PAGES, SITE_URL } from "@/content/site";

export const dynamic = "force-static";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const posts = await getPosts();
  const newest = posts[0];
  return [
    { url: `${SITE_URL}/`, priority: 1 },
    ...DOCS_PAGES.map((page) => ({ url: `${SITE_URL}${page.href}/`, priority: 0.8 })),
    {
      url: absolute(`${BLOG_PATH}/`),
      priority: 0.7,
      ...(newest ? { lastModified: newest.updated ?? newest.date } : {}),
    },
    ...posts.map((post) => ({
      url: absolute(postPath(post.slug)),
      lastModified: post.updated ?? post.date,
      priority: 0.6,
    })),
  ];
}
