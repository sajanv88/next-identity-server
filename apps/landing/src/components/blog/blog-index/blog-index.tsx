import { RssIcon } from "@nuvui/icons";
import type { Post } from "@/content/blog/posts";
import { BLOG_FEED_PATH } from "@/content/blog/urls";
import { PostCard } from "../post-card/post-card";
import "./blog-index.scss";

/** The blog's list: its heading, the newest post larger, then the rest, newest first. */
export function BlogIndex({ posts }: { posts: Post[] }) {
  const [newest, ...rest] = posts;
  return (
    <div className="blog-index">
      <header className="blog-index__head">
        <p className="blog-index__kicker">Blog</p>
        <h1 className="blog-index__title">Notes from building an identity server</h1>
        <p className="blog-index__lead">
          Release notes, and how Next-Identity Server works and why: single sign-on, webhooks,
          sign-in for AI agents, and running identity on infrastructure you own.
        </p>
        <a className="blog-index__feed" href={BLOG_FEED_PATH}>
          <RssIcon size={16} />
          Follow with RSS
        </a>
      </header>
      {newest ? <PostCard post={newest} featured /> : null}
      {rest.length > 0 ? (
        <ul className="blog-index__list">
          {rest.map((post) => (
            <li key={post.slug}>
              <PostCard post={post} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
