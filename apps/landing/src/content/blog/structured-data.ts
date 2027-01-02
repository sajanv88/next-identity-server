import { BLOG_DESCRIPTION, BLOG_PATH, PRODUCT_NAME, SITE_URL } from "../site";
import { AUTHORS } from "./authors";
import type { Post } from "./posts";
import { TAGS } from "./tags";
import { absolute, BLOG_NAME, postImagePath, postPath } from "./urls";

// What search engines read about the blog and its posts (schema.org), beside the pages.

const BLOG_URL = absolute(`${BLOG_PATH}/`);

function person(post: Post) {
  const author = AUTHORS[post.author];
  return { "@type": "Person", name: author.name, url: author.url, sameAs: [author.github] };
}

/** The list page: the blog, and each post in it. */
export function blogData(posts: Post[]) {
  return {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: BLOG_NAME,
    description: BLOG_DESCRIPTION,
    url: BLOG_URL,
    inLanguage: "en",
    publisher: { "@type": "Organization", name: PRODUCT_NAME, url: `${SITE_URL}/` },
    blogPost: posts.map((post) => ({
      "@type": "BlogPosting",
      headline: post.title,
      url: absolute(postPath(post.slug)),
      datePublished: post.date,
      dateModified: post.updated ?? post.date,
      author: person(post),
    })),
  };
}

/** A post's page: the post, and where it sits in the site. */
export function postData(post: Post) {
  const url = absolute(postPath(post.slug));
  return [
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: post.title,
      description: post.summary,
      url,
      mainEntityOfPage: url,
      image: absolute(postImagePath(post.slug)),
      datePublished: post.date,
      dateModified: post.updated ?? post.date,
      author: person(post),
      publisher: { "@type": "Organization", name: PRODUCT_NAME, url: `${SITE_URL}/` },
      keywords: post.tags.map((tag) => TAGS[tag]),
      wordCount: post.words,
      inLanguage: "en",
      isPartOf: { "@type": "Blog", name: BLOG_NAME, url: BLOG_URL },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Blog", item: BLOG_URL },
        { "@type": "ListItem", position: 2, name: post.title, item: url },
      ],
    },
  ];
}
