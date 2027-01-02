import { AUTHORS } from "@/content/blog/authors";
import { formatDay, type PostFacts } from "@/content/blog/posts";
import "./byline.scss";

/** Who wrote a post, when, and how long it takes to read. */
export function Byline({
  post,
  minutes,
}: {
  post: Pick<PostFacts, "author" | "date" | "updated">;
  minutes: number;
}) {
  const author = AUTHORS[post.author];
  return (
    <p className="byline">
      <span>
        By <a href={author.url}>{author.name}</a>
      </span>
      <time dateTime={post.date}>{formatDay(post.date)}</time>
      {post.updated ? (
        <span>
          Updated <time dateTime={post.updated}>{formatDay(post.updated)}</time>
        </span>
      ) : null}
      <span>{minutes} min read</span>
    </p>
  );
}
