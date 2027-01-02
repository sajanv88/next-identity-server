import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@nuvui/react";
import type { Route } from "next";
import Link from "next/link";
import { formatDay, type Post } from "@/content/blog/posts";
import { TAGS } from "@/content/blog/tags";
import { BLOG_PATH } from "@/content/site";
import "./post-card.scss";

/** A post in the blog's list. The title is the link; the newest post is drawn larger. */
export function PostCard({ post, featured = false }: { post: Post; featured?: boolean }) {
  return (
    <Card className={featured ? "post-card post-card--featured" : "post-card"}>
      <CardHeader>
        <CardDescription>
          <time dateTime={post.date}>{formatDay(post.date)}</time> · {post.minutes} min read
        </CardDescription>
        <CardTitle asChild>
          <h2>
            <Link className="post-card__link" href={`${BLOG_PATH}/${post.slug}` as Route}>
              {post.title}
            </Link>
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="post-card__body">
        <p className="post-card__summary">{post.summary}</p>
        <ul className="post-card__tags" aria-label="Tags">
          {post.tags.map((tag) => (
            <li key={tag}>
              <Badge variant="outline">{TAGS[tag]}</Badge>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
