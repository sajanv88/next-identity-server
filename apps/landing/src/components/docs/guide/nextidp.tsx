import type { Route } from "next";
import Link from "next/link";
import { DOCS_PAGES } from "@/content/site";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink } from "../content/content";

const PACKAGES = {
  node: {
    language: "Node.js 24+",
    package: <a href="https://www.npmjs.com/package/nextidp">nextidp on npm</a>,
    frameworks: "Next.js, Express, Fastify, Hono, NestJS, Node's own server, edge runtimes",
  },
  python: {
    language: "Python 3.11+",
    package: <a href="https://pypi.org/project/nextidp/">nextidp on PyPI</a>,
    frameworks: "FastAPI, Flask, the MCP Python SDK, httpx",
  },
  dotnet: {
    language: ".NET 10+",
    package: <a href="https://www.nuget.org/packages/NextIdp.AspNetCore">NextIdp on NuGet</a>,
    frameworks: "ASP.NET Core, Razor Pages, Blazor, gRPC, the MCP C# SDK, worker services",
  },
  go: {
    language: "Go 1.26+",
    package: (
      <a href="https://pkg.go.dev/github.com/sajanv88/next-identity-server/packages/nextidp-go">
        nextidp for Go on pkg.go.dev
      </a>
    ),
    frameworks: "chi, net/http, Fiber v3, gRPC, the MCP Go SDK",
  },
} as const;

/** nextidp: what the four packages share. Each language's code is on its own page. */
export function Nextidp() {
  const languages = DOCS_PAGES.filter(
    (page): page is Extract<(typeof DOCS_PAGES)[number], { key: keyof typeof PACKAGES }> =>
      page.key in PACKAGES,
  );
  return (
    <Section id="nextidp" title="Apps and APIs with nextidp">
      <p className="article__text">
        nextidp does an app's whole side of OpenID Connect in one call: the code flow with PKCE, the
        ID token's checks, the session, refreshing tokens before they expire, and signing out of the
        app or of this server too. For APIs and MCP servers it checks tokens and their scopes, and
        it gets tokens for services. It's one package in each of four languages, with the same
        settings (<C>IDP_*</C>), routes and behaviour; each has its own page.
      </p>
      <DataTable
        caption="nextidp in each language"
        head={["Language", "Package", "Works with", "Guide"]}
        rows={languages.map((page) => [
          PACKAGES[page.key].language,
          PACKAGES[page.key].package,
          PACKAGES[page.key].frameworks,
          <Link key="guide" href={page.href as Route}>
            {page.name}
          </Link>,
        ])}
      />

      <Subheading id="nextidp-routes">Its routes, and when a sign-in fails</Subheading>
      <DataTable
        caption="nextidp's routes"
        head={["Route", "What it does"]}
        rows={[
          [
            <C key="r">GET /auth/login?returnTo=/path</C>,
            "Starts a sign-in that comes back to the path (this app's paths only)",
          ],
          [<C key="r">GET /auth/callback</C>, "Finishes it: the redirect URI you registered"],
          [
            <C key="r">POST /auth/logout</C>,
            "Revokes the refresh token and ends the app's session; with signOutOfIdp=true, this server's too",
          ],
          [
            <C key="r">POST /auth/backchannel-logout</C>,
            "With sessions in a store: this server ends a session",
          ],
          [
            <C key="r">POST /auth/refresh</C>,
            "Node.js, Python and Go: new tokens now, then back to the form's returnTo",
          ],
        ]}
      />
      <p className="article__text">
        A failed sign-in lands on <C>/?error=</C> with <C>access_denied</C>, <C>expired</C>,{" "}
        <C>state_mismatch</C>, <C>token_failed</C> or <C>invalid_id_token</C>, for your page to
        explain. The login route passes on <C>prompt</C> (<C>login</C>, <C>consent</C>,{" "}
        <C>select_account</C>, which needs <a href="#security-accounts">the account picker</a>, or{" "}
        <C>create</C> for an invitation), <C>login_hint</C> (an email, which sends someone at a
        company with <a href="#sso">single sign-on</a> straight to it), <C>ui_locales</C> and{" "}
        <C>organization</C> (see{" "}
        <DocsLink page="organizations" id="org-sign-in">
          Organizations
        </DocsLink>
        ), and nothing else from the query. <C>/auth/login?ui_locales=nl</C> shows sign-in in Dutch
        when that language is on (<a href="#languages">Languages</a>).
      </p>

      <Subheading id="nextidp-api">How APIs check tokens</Subheading>
      <p className="article__text">
        An API needs only the issuer and its audience, its own URI exactly as in{" "}
        <C>OAUTH_RESOURCES</C>. Apps that call it ask for tokens with that URI as <C>resource</C>,
        so they get JWTs nextidp checks against the published keys: signature, issuer, audience,
        expiry and the scopes each route needs, with no call to this server per request. The keys
        are kept ten minutes, and fetched again, at most once a minute, for a token signed with one
        nextidp doesn't know yet, so a rotated key is picked up at once. An opaque token (one asked
        for without <C>resource</C>) is checked by introspection instead, with the API's own client
        ID and secret, and each answer is kept a minute. A refused call gets 401 or 403 with the RFC
        6750 challenge; a token that can't be checked, while this server is down, gets a 503, never
        a pass.
      </p>
      <p className="article__text">
        <strong>Revocation.</strong> Because a JWT is checked without asking this server, signing
        someone out or revoking their tokens doesn't reach an API that already holds one: it works
        until its own expiry, plus the 60 seconds of clock skew nextidp allows. What stops at once
        is the refresh token, so no new access token is issued, and an opaque token is refused
        within a minute. To keep that window short, give access tokens a short lifetime:{" "}
        <C>ACCESS_TOKEN_LIFETIME</C> (10 minutes by default), or a shorter one for one API with{" "}
        <C>access=</C> in <C>OAUTH_RESOURCES</C> (<a href="#resources">Your APIs</a>), such as{" "}
        <C>access=2m</C> for an MCP server.
      </p>

      <Subheading id="nextidp-mcp">MCP servers</Subheading>
      <p className="article__text">
        An MCP server publishes its protected resource metadata, and every 401 names it, so MCP
        clients find this server to sign in with. Each MCP request is checked as above, locally
        against the kept keys, so however short a tool call is, it costs no round trip to this
        server. Its tools call other APIs with token exchange: the person's token, traded for one
        meant for that API, within the client's <C>tokenExchange</C> policy, never passed on. Each
        exchanged token is kept until a minute before it expires, and never past the token it came
        from, per token, API and scopes, so a burst of tool calls costs one exchange.
      </p>
      <p className="article__text">
        A token whose person signed out still passes until it expires, plus the 60 seconds of skew,
        so give the MCP server a short lifetime: <C>https://mcp.example.com/mcp mcp access=2m</C>{" "}
        makes it three minutes at most. An exchanged token lasts the lifetime of the API it's for.
      </p>

      <Subheading id="nextidp-store">Sessions in a store, and back-channel logout</Subheading>
      <p className="article__text">
        By default a session lives in its encrypted cookie, and this server can't reach it. With a
        store (Redis, a database, a distributed cache) the cookie holds only a key, and the app
        answers <C>POST /auth/backchannel-logout</C>: register{" "}
        <C>https://app.example.com/auth/backchannel-logout</C> as the client's{" "}
        <C>backchannelLogoutUri</C> in <C>clients:provision</C>, and when someone's session ends
        here, the app's sessions from it end too. This server sends logout tokens only to an https
        address on a public network, and only for apps that hold a refresh token (
        <C>offline_access</C>).
      </p>
    </Section>
  );
}
