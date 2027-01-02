import { AUTHOR } from "../site";

/** Who writes the blog's posts. A post names one by its key. */
export const AUTHORS = {
  sajan: {
    name: "Sajankumar Vijayan",
    url: AUTHOR.website,
    github: AUTHOR.github,
  },
} as const;

export type AuthorKey = keyof typeof AUTHORS;

export const AUTHOR_KEYS = Object.keys(AUTHORS) as [AuthorKey, ...AuthorKey[]];
