import { Badge, Separator } from "@nuvui/react";
import type { Route } from "next";
import Link from "next/link";
import type { Post } from "@/content/blog/posts";
import { TAGS } from "@/content/blog/tags";
import { postPath } from "@/content/blog/urls";
import { repo } from "@/content/site";
import "./post-footer.scss";

type Neighbour = Pick<Post, "slug" | "title"> | undefined;

/** The end of a post: its tags, where to change it, and the posts before and after it. */
export function PostFooter({
  post,
  newer,
  older,
}: {
  post: Pick<Post, "slug" | "tags">;
  newer: Neighbour;
  older: Neighbour;
}) {
  return (
    <footer className="post-footer">
      <Separator />
      <div className="post-footer__row">
        <ul className="post-footer__tags" aria-label="Tags">
          {post.tags.map((tag) => (
            <li key={tag}>
              <Badge variant="outline">{TAGS[tag]}</Badge>
            </li>
          ))}
        </ul>
        <a
          className="post-footer__edit"
          href={repo(`edit/main/apps/landing/src/content/blog/${post.slug}.mdx`)}
        >
          Edit this post on GitHub
        </a>
      </div>
      {newer || older ? (
        <nav className="post-footer__more" aria-label="More posts">
          {newer ? (
            <Link className="post-footer__post" href={postPath(newer.slug) as Route}>
              <span className="post-footer__direction">Newer</span>
              {newer.title}
            </Link>
          ) : null}
          {older ? (
            <Link
              className="post-footer__post post-footer__post--older"
              href={postPath(older.slug) as Route}
            >
              <span className="post-footer__direction">Older</span>
              {older.title}
            </Link>
          ) : null}
        </nav>
      ) : null}
    </footer>
  );
}
