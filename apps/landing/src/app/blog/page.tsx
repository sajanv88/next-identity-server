import type { Metadata } from "next";
import { BlogIndex } from "@/components/blog/blog-index/blog-index";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { getPosts } from "@/content/blog/posts";
import { BLOG_DESCRIPTION, PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `Blog · ${PRODUCT_NAME}`,
  description: BLOG_DESCRIPTION,
};

export default async function BlogPage() {
  const posts = await getPosts();
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="blog" />
      <main id="content">
        <BlogIndex posts={posts} />
      </main>
      <SiteFooter />
    </div>
  );
}
