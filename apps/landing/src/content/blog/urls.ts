import { BLOG_PATH, PRODUCT_NAME, SITE_URL } from "../site";

/** What the blog calls itself, in titles and the feed. */
export const BLOG_NAME = `${PRODUCT_NAME} blog`;

export const BLOG_FEED_PATH = `${BLOG_PATH}/feed.xml`;

/** The feed, for the page head of the blog's pages. */
export const BLOG_FEED_LINKS = {
  "application/rss+xml": [{ url: BLOG_FEED_PATH, title: BLOG_NAME }],
};

/** A post's address on the site, with the trailing slash every page has. */
export function postPath(slug: string): string {
  return `${BLOG_PATH}/${slug}/`;
}

/** A post's link preview. */
export function postImagePath(slug: string): string {
  return `${BLOG_PATH}/${slug}/og.png`;
}

/** An address on the site as one a search engine or a feed reader can follow. */
export function absolute(path: string): string {
  return `${SITE_URL}${path}`;
}
