import "server-only";
import type { TableOfContentsItem } from "@nuvui/react";
import type { MDXContent } from "mdx/types";
import * as v from "valibot";
import { AUTHOR_KEYS } from "./authors";
import { TAG_KEYS } from "./tags";

/**
 * The published posts. A post is published by adding its line here; a file without one is a
 * draft. The imports are written out so the build finds every post.
 */
const ENTRIES = [
  {
    slug: "self-hosted-identity-server",
    load: () => import("./self-hosted-identity-server.mdx"),
  },
  {
    slug: "mcp-server-oauth",
    load: () => import("./mcp-server-oauth.mdx"),
  },
  {
    slug: "mcp-token-exchange",
    load: () => import("./mcp-token-exchange.mdx"),
  },
] as const;

export type PostSlug = (typeof ENTRIES)[number]["slug"];

const WORDS_PER_MINUTE = 230;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A day as YYYY-MM-DD, and a real one: 2027-02-30 isn't. */
const DaySchema = v.pipe(
  v.string(),
  v.regex(/^\d{4}-\d{2}-\d{2}$/, "a day is written YYYY-MM-DD"),
  v.check((day) => {
    const date = new Date(`${day}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
  }, "isn't a day on the calendar"),
);

const FactsSchema = v.pipe(
  v.strictObject({
    title: v.pipe(v.string(), v.minLength(10), v.maxLength(70)),
    summary: v.pipe(v.string(), v.minLength(50), v.maxLength(160)),
    date: DaySchema,
    updated: v.optional(DaySchema),
    tags: v.pipe(v.array(v.picklist(TAG_KEYS)), v.minLength(1), v.maxLength(3)),
    author: v.picklist(AUTHOR_KEYS),
  }),
  v.check((facts) => !facts.updated || facts.updated > facts.date, "updated is after date"),
);

export type PostFacts = v.InferOutput<typeof FactsSchema>;

export type Post = PostFacts & {
  slug: PostSlug;
  words: number;
  minutes: number;
  contents: TableOfContentsItem[];
  Content: MDXContent;
};

async function loadPost(entry: (typeof ENTRIES)[number]): Promise<Post> {
  if (!SLUG.test(entry.slug)) {
    throw new Error(`The blog post "${entry.slug}" needs a slug in lowercase words and hyphens.`);
  }
  const file = await entry.load();
  const facts = v.safeParse(FactsSchema, file.post);
  if (!facts.success) {
    throw new Error(`The blog post "${entry.slug}": ${v.summarize(facts.issues)}`);
  }
  return {
    ...facts.output,
    slug: entry.slug,
    words: file.words,
    minutes: Math.max(1, Math.round(file.words / WORDS_PER_MINUTE)),
    contents: file.contents,
    Content: file.default,
  };
}

let loaded: Promise<Post[]> | undefined;

/** Every published post, newest first. A post with wrong facts fails the build. */
export function getPosts(): Promise<Post[]> {
  loaded ??= Promise.all(ENTRIES.map(loadPost)).then((posts) => {
    const slugs = new Set(posts.map((post) => post.slug));
    if (slugs.size !== posts.length) throw new Error("Two blog posts have the same slug.");
    return posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  });
  return loaded;
}

export const POST_SLUGS: readonly PostSlug[] = ENTRIES.map((entry) => entry.slug);

/** The posts' days in words, as the site is in English. */
const DAY = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

export function formatDay(day: string): string {
  return DAY.format(new Date(`${day}T00:00:00Z`));
}
