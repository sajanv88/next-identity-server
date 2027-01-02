import type { Metadata } from "next";
import { BlogIndex } from "@/components/blog/blog-index/blog-index";
import { JsonLd } from "@/components/json-ld/json-ld";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { getPosts } from "@/content/blog/posts";
import { blogData } from "@/content/blog/structured-data";
import { absolute, BLOG_FEED_LINKS, BLOG_NAME } from "@/content/blog/urls";
import { BLOG_DESCRIPTION, BLOG_PATH, OG_IMAGE, PRODUCT_NAME } from "@/content/site";

const image = {
  url: OG_IMAGE.path,
  width: OG_IMAGE.width,
  height: OG_IMAGE.height,
  alt: OG_IMAGE.alt,
};

const url = absolute(`${BLOG_PATH}/`);

// openGraph and alternates replace the root layout's whole, so both are written out.
export const metadata: Metadata = {
  title: `Blog · ${PRODUCT_NAME}`,
  description: BLOG_DESCRIPTION,
  alternates: { canonical: url, types: BLOG_FEED_LINKS },
  openGraph: {
    type: "website",
    title: BLOG_NAME,
    description: BLOG_DESCRIPTION,
    url,
    siteName: PRODUCT_NAME,
    locale: "en_US",
    images: [image],
  },
  twitter: {
    card: "summary_large_image",
    title: BLOG_NAME,
    description: BLOG_DESCRIPTION,
    images: [image],
  },
};

export default async function BlogPage() {
  const posts = await getPosts();
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <JsonLd data={blogData(posts)} />
      <SkipLink />
      <SiteHeader current="blog" />
      <main id="content">
        <BlogIndex posts={posts} />
      </main>
      <SiteFooter />
    </div>
  );
}
