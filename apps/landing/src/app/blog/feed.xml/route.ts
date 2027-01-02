import { AUTHORS } from "@/content/blog/authors";
import { getPosts } from "@/content/blog/posts";
import { TAGS } from "@/content/blog/tags";
import { absolute, BLOG_FEED_PATH, BLOG_NAME, postPath } from "@/content/blog/urls";
import { BLOG_DESCRIPTION, BLOG_PATH } from "@/content/site";

// The blog as RSS 2.0, built once with the site. Its dates are the posts' own, so the same posts
// always make the same feed.

export const dynamic = "force-static";

function xml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** A day as RSS writes it (RFC 822), at midnight UTC. */
function rssDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toUTCString();
}

export async function GET() {
  const posts = await getPosts();
  const newest = posts[0];
  const items = posts.map((post) => {
    const link = absolute(postPath(post.slug));
    return [
      "    <item>",
      `      <title>${xml(post.title)}</title>`,
      `      <link>${xml(link)}</link>`,
      `      <guid isPermaLink="true">${xml(link)}</guid>`,
      `      <pubDate>${rssDate(post.date)}</pubDate>`,
      `      <description>${xml(post.summary)}</description>`,
      `      <dc:creator>${xml(AUTHORS[post.author].name)}</dc:creator>`,
      ...post.tags.map((tag) => `      <category>${xml(TAGS[tag])}</category>`),
      "    </item>",
    ].join("\n");
  });

  const feed = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">',
    "  <channel>",
    `    <title>${xml(BLOG_NAME)}</title>`,
    `    <link>${xml(absolute(`${BLOG_PATH}/`))}</link>`,
    `    <description>${xml(BLOG_DESCRIPTION)}</description>`,
    "    <language>en</language>",
    `    <atom:link href="${xml(absolute(BLOG_FEED_PATH))}" rel="self" type="application/rss+xml" />`,
    ...(newest
      ? [`    <lastBuildDate>${rssDate(newest.updated ?? newest.date)}</lastBuildDate>`]
      : []),
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");

  return new Response(feed, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
