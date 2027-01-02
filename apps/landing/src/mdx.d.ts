// What a blog post exports beside its content: its facts, written at its top, and what
// mdx/rehype-post-facts.mjs adds. @types/mdx declares the default export.
declare module "*.mdx" {
  export const post: unknown;
  export const contents: import("@nuvui/react").TableOfContentsItem[];
  export const words: number;
}
