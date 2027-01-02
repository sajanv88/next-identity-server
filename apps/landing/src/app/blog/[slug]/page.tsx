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
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { getPosts, POST_SLUGS } from "@/content/blog/posts";
import { TAGS } from "@/content/blog/tags";
import { BLOG_PATH, PRODUCT_NAME } from "@/content/site";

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
  return {
    title: `${post.title} · ${PRODUCT_NAME} blog`,
    description: post.summary,
  };
}

export default async function BlogPostPage({ params }: PageProps<"/blog/[slug]">) {
  const { post, newer, older } = await findPost((await params).slug);
  const { Content } = post;
  const [kicker] = post.tags;
  return (
    <div>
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
