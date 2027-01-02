import { Separator } from "@nuvui/react";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@nuvui/table/table";
import type { MDXComponents } from "mdx/types";
import type { Route } from "next";
import Link from "next/link";
import { type ComponentProps, isValidElement, type ReactNode } from "react";
import { Callout } from "@/components/blog/callout/callout";
import { Code } from "@/components/code/code";
import { C, DocsLink } from "@/components/docs/content/content";
import { Shot } from "@/components/docs/shot/shot";

// How the blog's posts are drawn: Markdown's elements as the docs draw them, and the components a
// post can use without importing them. Required by @next/mdx in the App Router.

/** A fenced block arrives as <pre><code className="language-ts">, and becomes the site's Code. */
function Pre({ children }: ComponentProps<"pre">) {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) {
    return <pre>{children}</pre>;
  }
  const language = children.props.className?.replace(/^language-/, "");
  const code = String(children.props.children ?? "").replace(/\n$/, "");
  return <Code code={code} {...(language ? { language } : {})} />;
}

/** A page of this site through next/link, anywhere else a plain link. */
function A({ href = "", children }: ComponentProps<"a">) {
  if (href.startsWith("/") || href.startsWith("#")) {
    return <Link href={href as Route}>{children}</Link>;
  }
  return (
    <a href={href} rel="noopener">
      {children}
    </a>
  );
}

const components: MDXComponents = {
  h2: ({ id, children }) => (
    <h2 id={id} className="article__heading blog-post__heading">
      {children}
    </h2>
  ),
  h3: ({ id, children }) => (
    <h3 id={id} className="article__subheading">
      {children}
    </h3>
  ),
  p: ({ children }) => <p className="article__text">{children}</p>,
  ul: ({ children }) => <ul className="article__list">{children}</ul>,
  ol: ({ children }) => <ol className="article__list">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="blog-post__quote">{children}</blockquote>,
  hr: () => <Separator />,
  a: A,
  pre: Pre,
  code: ({ children }) => <C>{children}</C>,
  table: ({ children }) => (
    <TableContainer className="data-table">
      <Table>{children}</Table>
    </TableContainer>
  ),
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children }) => <TableHead>{children}</TableHead>,
  td: ({ children }) => <TableCell>{children}</TableCell>,
  Callout,
  DocsLink,
  Shot,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
