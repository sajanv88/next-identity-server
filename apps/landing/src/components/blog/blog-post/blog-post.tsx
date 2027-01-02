import type { ReactNode } from "react";
import "./blog-post.scss";

/** A post's text. mdx-components.tsx gives its headings and quotes this block's classes. */
export function BlogPost({ children }: { children: ReactNode }) {
  return <div className="blog-post">{children}</div>;
}
