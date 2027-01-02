// Facts about the project the page repeats in several places.

export const PRODUCT_NAME = "Next-Identity Server";

/** The link preview's picture, drawn by src/app/og.png/route.tsx. */
export const OG_IMAGE = {
  path: "/og.png",
  width: 1200,
  height: 630,
  alt: `${PRODUCT_NAME}: enterprise SSO on infrastructure you own. SAML and OIDC single sign-on, SCIM provisioning, MFA and passkeys, audit logs, webhooks and sign-in for AI agents, with SDKs for Node.js, Python, .NET and Go.`,
};

/**
 * The site's public address, for links that leave the page (previews, the sitemap) and the
 * origin web vitals are accepted from. The image is built with it (landing.yaml passes the
 * LANDING_SITE_URL variable), and keeps it at run time; locally it's the dev server's.
 */
export const SITE_URL = (process.env.SITE_URL ?? "http://localhost:3002").replace(/\/$/, "");

/** What the site says it is, in search results and link previews. */
export const SITE_DESCRIPTION =
  "Open-source, self-hosted identity: SAML and OIDC SSO, SCIM, MFA and passkeys, audit logs, webhooks and sign-in for AI agents. One Docker image, MIT licensed.";

export const REPO_URL = "https://github.com/sajanv88/next-identity-server";

export const repo = (path: string) => `${REPO_URL}/${path}`;

/** Who to contact about the project. */
export const AUTHOR = {
  github: "https://github.com/sajanv88",
  website: "https://sajankumarv.com",
};

/** The step-by-step guide, at /docs. */
export const DOCS_PATH = "/docs";

/** The docs: the server's guide, then a page for nextidp in each language. */
export const DOCS_PAGES = [
  {
    key: "guide",
    href: DOCS_PATH,
    name: "Setting up the server",
    about: "From Docker Compose to Kubernetes, with screenshots.",
  },
  {
    key: "organizations",
    href: `${DOCS_PATH}/organizations`,
    name: "Organizations",
    about: "Your customers' companies: setup links, company sign-in, policies.",
  },
  {
    key: "webhooks",
    href: `${DOCS_PATH}/webhooks`,
    name: "Webhooks",
    about: "Your services told when accounts, apps and trusted origins change.",
  },
  {
    key: "node",
    href: `${DOCS_PATH}/node`,
    name: "nextidp for Node.js",
    about: "Next.js, Express, Fastify, Hono, NestJS and edge runtimes.",
  },
  {
    key: "python",
    href: `${DOCS_PATH}/python`,
    name: "nextidp for Python",
    about: "FastAPI, Flask and the MCP Python SDK.",
  },
  {
    key: "dotnet",
    href: `${DOCS_PATH}/dotnet`,
    name: "nextidp for .NET",
    about: "ASP.NET Core, gRPC and the MCP C# SDK.",
  },
  {
    key: "go",
    href: `${DOCS_PATH}/go`,
    name: "nextidp for Go",
    about: "chi, net/http, Fiber, gRPC and the MCP Go SDK.",
  },
] as const;

export type DocsPage = (typeof DOCS_PAGES)[number]["key"];

/** Where the navigation bar's main button leads: the first steps, on the home page. */
export const GET_STARTED_SECTION = "quick-start";

/**
 * The navigation bar's entries that open a panel: sections of the home page, by their ids,
 * each with a line that says what's there.
 */
export const NAV_GROUPS = [
  {
    name: "Product",
    sections: [
      {
        id: "use-cases",
        name: "Use cases",
        about: "Selling to enterprises, one sign-in for every app, AI agents.",
      },
      {
        id: "features",
        name: "Capabilities",
        about: "SSO, directory sync, MFA, APIs, agents and governance.",
      },
      { id: "why", name: "Why self-host", about: "Compared with a hosted identity provider." },
      { id: "security", name: "Security", about: "What's on by default, and how it's run." },
    ],
  },
  {
    name: "Get started",
    sections: [
      { id: "quick-start", name: "Quick start", about: "The server on your machine in minutes." },
      {
        id: "sdks",
        name: "SDKs",
        about: "nextidp for Node.js, Python, .NET and Go: sign-in in one call.",
      },
      { id: "how-it-works", name: "How it works", about: "An app's sign-in, step by step." },
      { id: "deploy", name: "Deploy", about: "The Docker image, the Helm chart and Argo CD." },
    ],
  },
] as const;

/** The blog, at /blog: release notes, and how and why the server works as it does. */
export const BLOG_PATH = "/blog";

export const BLOG_DESCRIPTION =
  "Release notes, and how Next-Identity Server works and why: single sign-on, webhooks, MCP sign-in and running your own identity server.";

/** The navigation bar's plain links, after the panels. `key` marks the one that's open. */
export const NAV_LINKS = [
  { key: "blog", href: BLOG_PATH, name: "Blog" },
  { key: "faq", href: "/#faq", name: "FAQ" },
] as const;

export type NavLink = (typeof NAV_LINKS)[number]["key"];
