import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@nuvui/react";
import { repo } from "@/content/site";
import "./faq.scss";

export const QUESTIONS = [
  {
    id: "licence",
    question: "Is it free for commercial use?",
    answer:
      "Yes. It's MIT licensed: run it in production, for as many users and apps as you have, with no licence key and nothing to pay.",
  },
  {
    id: "production",
    question: "Is anyone running it in production?",
    answer:
      "Yes. Strolio (invoicing and payment links for freelancers) and AAYV (AI code review for GitHub pull requests) sign their users in with it. You can also deploy it on your own server from the ServerOS marketplace in under 50 seconds.",
  },
  {
    id: "hosted",
    question: "Is this a hosted service?",
    answer:
      "No. You run it, on your own domain and your own database, and your users' accounts never leave it. It's MIT licensed.",
  },
  {
    id: "flows",
    question: "Which OAuth and OIDC flows does it support?",
    answer:
      "The authorization code flow with PKCE (S256) for apps that sign people in, refresh tokens that rotate, client credentials for services that call your APIs, and token exchange (RFC 8693) for MCP servers that call them for the person. An app can push its authorization request from its server first (PAR, RFC 9126): it's authenticated and checked before the user sees anything, and the browser carries only a one-time request_uri. No implicit flow and no device flow: they're the ones that go wrong.",
  },
  {
    id: "webhooks",
    question: "Can my services hear when an account changes?",
    answer:
      "Yes, with webhooks. An admin turns them on at /admin/webhooks and adds one for a service, choosing its events: sign-ups, sign-ins, disabled and deleted accounts, removed access, app and trusted origin changes. Each event is a Security Event Token (RFC 8417) signed with the server's keys and addressed to that service, so it checks it against the JWKS with no secret to share; nextidp does it in one line in Node.js, Python, .NET and Go. One that isn't delivered is tried again 15 minutes, 1 hour and 8 hours later, then the admins get an email.",
  },
  {
    id: "accounts",
    question: "Can someone stay signed in to two accounts?",
    answer:
      "Yes, with ACCOUNT_PICKER=true. A browser keeps up to five accounts signed in and switches between them from the top bar. When an app signs someone in and more than one account is there, they pick which, so reconnecting an app, such as Claude to an MCP server, can sign in as the other account. Sign out signs out of all of them.",
  },
  {
    id: "clients",
    question: "How do I add an app?",
    answer:
      "Sign in as an admin, open /admin/clients and add it with its redirect URI. A confidential client gets a secret, shown once; a public one, such as a single-page app, uses PKCE alone. For many apps, declare them in a JSON file and run pnpm clients:provision.",
  },
  {
    id: "apis",
    question: "Can my own APIs check its tokens?",
    answer:
      "Yes. List them in OAUTH_RESOURCES and an app that names one as resource gets a JWT whose audience is that API. Your API checks it against /jwks, with no call to this server. Only apps linked to an API get tokens for it.",
  },
  {
    id: "sdks",
    question: "Is there an SDK for my language?",
    answer:
      "nextidp, for Node.js on npm (Next.js, Express, Fastify, Hono, NestJS, Node's own server and edge runtimes), for Python on PyPI (FastAPI, Flask and the MCP Python SDK), for .NET on NuGet (ASP.NET Core, gRPC and the MCP C# SDK), and for Go as a Go module (chi, net/http, Fiber, gRPC and the MCP Go SDK). All four sign people in, keep sessions, check API tokens and serve MCP servers the same way; the Node, Python and Go ones share cookies and store records, so a Node app and a Go app can share sessions. Any other language connects with its own OIDC library: the server is standard OpenID Connect.",
  },
  {
    id: "mcp-clients",
    question: "Can AI agents sign in to my MCP servers through it?",
    answer:
      "Yes. Mark an MCP server with mcp after its URL in OAUTH_RESOURCES. A client that publishes a Client ID Metadata Document signs in from a host you allow in MCP_CLIENT_HOSTS; one without registers itself (Dynamic Client Registration) when CLIENT_REGISTRATION is open, or token for only those given a registration token from /admin/clients. Both are off until you set them. Either way the person sees a consent screen that says the app added itself, and the app gets tokens only for your MCP servers. One that registered itself and that nobody signs in with is deleted after 7 days.",
  },
  {
    id: "mcp-server",
    question: "How do I put sign-in in front of my own MCP server?",
    answer:
      "With nextidp: turn on resourceMetadata and the server publishes its protected resource metadata (RFC 9728), and every 401 names it, which is how MCP clients find this server. requireToken (IdpGuard in NestJS) checks each request's token and its scopes. It works with Express, Fastify, Hono, Next.js, NestJS and Node's own server, in Python with FastAPI, Flask and the MCP Python SDK, in .NET with ASP.NET Core and the MCP C# SDK, and in Go with chi, net/http, Fiber and the MCP Go SDK; apps/example-mcp in the repository is a whole one.",
  },
  {
    id: "mcp-exchange",
    question: "Can my MCP server call my other APIs for the person?",
    answer:
      "Yes, without passing their token on. With token exchange (RFC 8693) it trades the person's token for one meant for that API, as the same person, with the MCP server named in the token's act claim. Nothing is allowed until you give its client a tokenExchange policy in the provisioning file, naming which API's tokens it may trade, for which APIs and scopes. In nextidp it's one call: exchangeToken(), exchange_token() in Python, ExchangeAsync() in .NET, or ExchangeToken() in Go.",
  },
  {
    id: "organizations",
    question: "My customers are companies. Can each one have its own sign-in?",
    answer:
      "Yes. Turn on the organization API and your product creates an organization for each customer, under its own id. A setup link lets the company's admin prove its email domains and connect its Okta, Entra ID or other identity provider, then require it, or two-factor, for its people. Your apps send people to their company's sign-in with the organization's id, and the ID token says how they signed in. One account can belong to as many of your customers as your product decides: memberships and roles stay in your product. The Organizations page of the docs has the whole of it.",
  },
  {
    id: "cookie",
    question: "Can my apps skip OIDC?",
    answer:
      "Apps on the same parent domain can read the shared session cookie instead. Do that only for apps you fully trust: every subdomain receives that cookie.",
  },
  {
    id: "email",
    question: "What sends the emails?",
    answer:
      "Any SMTP server in production, such as Cloudflare's. The emails are React Email templates with your name and logo, in HTML and plain text. Locally, every email is printed in the terminal, links included.",
  },
  {
    id: "turnstile",
    question: "Do I need Cloudflare Turnstile?",
    answer:
      "No. It's on when both of its keys are set and off when neither is. With it on, the forms need JavaScript; without it, they work with JavaScript off.",
  },
  {
    id: "look",
    question: "Can I change how it looks?",
    answer:
      "Set APP_NAME and LOGO_URL and every page, email and authenticator entry carries your name and logo. Users pick light or dark and one of six themes, and every screen is built on nuvui's tokens, so a color you change, changes everywhere.",
  },
  {
    id: "upgrades",
    question: "How do upgrades work?",
    answer:
      "Each release is a version tag with its own image and Helm chart. Upgrading is a new chart version: the database migrations run as a job before the new pods start, and a migration is never edited once it's released.",
  },
  {
    id: "help",
    question: "Where do I get help?",
    answer:
      "Open an issue on GitHub for a bug or a question. The README and CLAUDE.md in the repository describe how each part works and how to deploy it.",
  },
];

export function Faq() {
  return (
    <section className="section section--muted" id="faq" aria-labelledby="faq-title">
      <div className="section__inner faq">
        <div className="section__intro">
          <p className="section__eyebrow">FAQ</p>
          <h2 className="section__title" id="faq-title">
            Questions people ask
          </h2>
          <p className="section__lead">
            Something else?{" "}
            <a className="faq__link" href={repo("issues")}>
              Open an issue
            </a>{" "}
            and ask.
          </p>
        </div>
        <Accordion type="single" collapsible className="faq__list">
          {QUESTIONS.map((item) => (
            <AccordionItem key={item.id} value={item.id}>
              <AccordionTrigger>{item.question}</AccordionTrigger>
              <AccordionContent>{item.answer}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>
    </section>
  );
}
