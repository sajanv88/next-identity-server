import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@nuvui/react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BlogPost } from "@/components/blog/blog-post/blog-post";
import { Byline } from "@/components/blog/byline/byline";
import { PostFooter } from "@/components/blog/post-footer/post-footer";
import { Article } from "@/components/docs/article/article";
import { JsonLd } from "@/components/json-ld/json-ld";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { AUTHORS } from "@/content/blog/authors";
import { getPosts, POST_SLUGS } from "@/content/blog/posts";
import { postData } from "@/content/blog/structured-data";
import { TAGS } from "@/content/blog/tags";
import { absolute, BLOG_FEED_LINKS, BLOG_NAME, postImagePath, postPath } from "@/content/blog/urls";
import { BLOG_PATH, OG_IMAGE, PRODUCT_NAME } from "@/content/site";

// Every post is prerendered; any other address under /blog is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return POST_SLUGS.map((slug) => ({ slug }));
}

async function findPost(slug: string) {
  const posts = await getPosts();
  const index = posts.findIndex((post) => post.slug === slug);
  const post = posts[index];
  if (!post) notFound();
  return { post, newer: posts[index - 1], older: posts[index + 1] };
}

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const { post } = await findPost((await params).slug);
  const author = AUTHORS[post.author];
  const url = absolute(postPath(post.slug));
  const image = {
    url: postImagePath(post.slug),
    width: OG_IMAGE.width,
    height: OG_IMAGE.height,
    alt: `${post.title}, on the ${BLOG_NAME}`,
  };
  // A page's openGraph and alternates replace the root layout's whole, so both are written out.
  return {
    title: `${post.title} · ${BLOG_NAME}`,
    description: post.summary,
    authors: [{ name: author.name, url: author.url }],
    alternates: { canonical: url, types: BLOG_FEED_LINKS },
    openGraph: {
      type: "article",
      title: post.title,
      description: post.summary,
      url,
      siteName: PRODUCT_NAME,
      locale: "en_US",
      publishedTime: post.date,
      modifiedTime: post.updated ?? post.date,
      authors: [author.url],
      tags: post.tags.map((tag) => TAGS[tag]),
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.summary,
      images: [image],
    },
  };
}

export default async function BlogPostPage({ params }: PageProps<"/blog/[slug]">) {
  const { post, newer, older } = await findPost((await params).slug);
  const { Content } = post;
  const [kicker] = post.tags;
  return (
    <div>
      <JsonLd data={postData(post)} />
      <SkipLink />
      <SiteHeader current="blog" />
      <main id="content">
        <Article
          kicker={kicker ? TAGS[kicker] : "Blog"}
          title={post.title}
          lead={post.summary}
          contents={post.contents}
          crumbs={
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink asChild>
                    <Link href={BLOG_PATH as Route}>Blog</Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>{post.title}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          }
          meta={<Byline post={post} minutes={post.minutes} />}
        >
          <BlogPost>
            <Content />
          </BlogPost>
          <PostFooter post={post} newer={newer} older={older} />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
