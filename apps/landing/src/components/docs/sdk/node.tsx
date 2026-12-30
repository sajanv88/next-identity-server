import type { TableOfContentsItem } from "@nuvui/react";
import { repo } from "@/content/site";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Step, Steps } from "../steps/steps";

const NPM = "https://www.npmjs.com/package/nextidp";
const README = repo("tree/main/packages/nextidp#readme");

/** The page's headings, in order. */
export const nodeContents: TableOfContentsItem[] = [
  { id: "node-sign-in", title: "Sign people in to Next.js" },
  { id: "node-links", title: "Sign-in links", depth: 2 },
  { id: "node-frameworks", title: "Express, Fastify, Hono and Node" },
  { id: "node-express", title: "Express", depth: 2 },
  { id: "node-fastify", title: "Fastify", depth: 2 },
  { id: "node-hono", title: "Hono, and edge runtimes", depth: 2 },
  { id: "node-store", title: "Sessions in a store" },
  { id: "node-api", title: "Protect an API" },
  { id: "node-mcp", title: "An MCP server" },
  { id: "node-service", title: "Call an API as a service" },
  { id: "node-management", title: "The management API" },
  { id: "node-webhooks", title: "Webhooks" },
];

export function NodeGuide() {
  return (
    <>
      <Section id="node-sign-in" title="Sign people in to Next.js">
        <p className="article__text">
          <a href={NPM}>nextidp</a> does an app's whole side of OpenID Connect: the code flow with
          PKCE, the ID token's checks, an encrypted session cookie (no database), refreshing tokens
          before they expire, and signing out of the app or of the auth server too. It needs Node 24
          or later, or an edge runtime. The{" "}
          <a href={repo("tree/main/apps/example-client")}>example client</a> runs on it.
        </p>
        <Steps>
          <Step title="Install it and register the app">
            <Code language="sh" title="Terminal" label="Installing nextidp" code="npm i nextidp" />
            <p className="article__text">
              In OIDC clients, register the app with the redirect URI{" "}
              <C>https://app.example.com/auth/callback</C>. Public works (PKCE alone), or
              confidential if the app keeps a secret (
              <GuideLink id="register-app">Register an app</GuideLink>).
            </p>
          </Step>
          <Step title="Give it five settings">
            <Code
              language="dotenv"
              title=".env"
              label="nextidp's settings"
              code={`IDP_ISSUER=https://auth.example.com
IDP_CLIENT_ID=your-client-id
# Confidential clients only
IDP_CLIENT_SECRET=
IDP_APP_URL=https://app.example.com
# At least 32 characters: openssl rand -base64 32
IDP_SECRET=`}
            />
          </Step>
          <Step title="Call idp(), and add its route and the proxy">
            <Code
              language="ts"
              title="src/auth.ts"
              label="Creating the client"
              code={`import { idp } from "nextidp/next";

// Reads IDP_* on first use, so \`next build\` needs none of them.
export const auth = idp();`}
            />
            <Code
              language="ts"
              title="src/app/auth/[...nextidp]/route.ts"
              label="nextidp's routes"
              code={`import { auth } from "@/auth";

export const { GET, POST } = auth.routes();`}
            />
            <Code
              language="ts"
              title="src/proxy.ts"
              label="The proxy"
              code={`import { auth } from "@/auth";

// Signed-out visitors of /dashboard go to sign in; tokens are refreshed before they expire.
export const proxy = auth.proxy({ protect: ["/dashboard"] });

export const config = { matcher: ["/((?!auth/|_next/|favicon.ico).*)"] };`}
            />
          </Step>
          <Step title="Read the session">
            <Code
              language="tsx"
              title="src/app/dashboard/page.tsx"
              label="Using the session"
              code={`import { auth } from "@/auth";

export default async function Dashboard() {
  const session = await auth.requireSession("/dashboard");
  return <h1>Hello, {session.user.name ?? session.user.email}</h1>;
}`}
            />
            <p className="article__text">
              <C>session.accessToken</C> calls your APIs as the person. The refresh token and the ID
              token stay in the encrypted cookie: nothing in the browser can read them.
            </p>
          </Step>
        </Steps>

        <Subheading id="node-links">Sign-in links, and signing out</Subheading>
        <Code
          language="tsx"
          title="Anywhere in the app"
          label="Sign-in links and the sign-out form"
          code={`<a href="/auth/login?returnTo=/dashboard">Sign in</a>
<a href={auth.signInPath("/", { uiLocales: "nl", loginHint: email })}>Inloggen</a>

<form method="post" action="/auth/logout">
  <button>Sign out</button>
  <button name="signOutOfIdp" value="true">Sign out of the auth server too</button>
</form>`}
        />
        <p className="article__text">
          The routes, the codes a failed sign-in lands with, and what <C>ui_locales</C> and{" "}
          <C>login_hint</C> do are the same in every language:{" "}
          <GuideLink id="nextidp-routes">Its routes, and when a sign-in fails</GuideLink>. An
          organization's sign-in (<C>{'signInPath("/", { organization })'}</C>) and invitations (
          <C>prompt: "create"</C>) are on{" "}
          <DocsLink page="organizations" id="org-sign-in">
            Organizations
          </DocsLink>
          . <C>pushedAuthorization: "auto"</C> pushes each sign-in first when the server offers it (
          <GuideLink id="par">PAR</GuideLink>).
        </p>
      </Section>

      <Section id="node-frameworks" title="Express, Fastify, Hono and Node">
        <p className="article__text">
          The same settings, routes and cookies in every framework. Each entry point reads and
          refreshes the session on every request, and answers nextidp's routes under <C>/auth</C>.
        </p>

        <Subheading id="node-express">Express</Subheading>
        <Code
          language="ts"
          title="app.ts"
          label="Signing people in to an Express app"
          code={`import express from "express";
import { idp } from "nextidp/express";

const auth = idp();
const app = express();

// nextidp's routes, and the session (refreshed before it expires) on every other request.
app.use(auth.express());

app.get("/dashboard", auth.requireSession(), (req, res) => {
  res.render("dashboard", { user: auth.sessionOf(req)?.user });
});`}
        />
        <p className="article__text">
          For Node's own HTTP server, <C>nextidp/node</C> has <C>auth.handle(req, res)</C> for the
          routes, then <C>auth.requireSession(req, res)</C>.
        </p>

        <Subheading id="node-fastify">Fastify</Subheading>
        <Code
          language="ts"
          title="app.ts"
          label="Signing people in to a Fastify app"
          code={`import Fastify from "fastify";
import { idp } from "nextidp/fastify";

const auth = idp();
const app = Fastify();

// Before your routes: it covers every plugin and prefix of the app.
await app.register(auth.fastify());

app.get("/dashboard", { onRequest: auth.requireSession() }, async (request) => ({
  user: auth.sessionOf(request)?.user,
}));`}
        />

        <Subheading id="node-hono">Hono, and edge runtimes</Subheading>
        <p className="article__text">
          <C>nextidp/hono</C> works wherever Hono does. The core uses only Web APIs, so it runs on
          Cloudflare Workers, Vercel Edge, Deno and Bun as well as Node. On Workers, pass the
          settings from the bindings: <C>{"idp(() => ({ env: bindings }))"}</C>.
        </p>
        <Code
          language="ts"
          title="src/index.ts"
          label="Signing people in to a Hono app"
          code={`import { Hono } from "hono";
import { idp, type IdpEnv } from "nextidp/hono";

const auth = idp();
const app = new Hono<IdpEnv>();

app.all("/auth/*", auth.routes());
app.use(auth.middleware()); // c.get("session"), refreshed before it expires

app.get("/dashboard", auth.requireSession(), (c) =>
  c.text(\`Hello, \${c.get("session")?.user.name}\`),
);`}
        />
      </Section>

      <Section id="node-store" title="Sessions in a store, and back-channel logout">
        <p className="article__text">
          Sessions live in their encrypted cookie by default. Pass a <C>store</C> (Redis, a
          database, or <C>memoryStore()</C> for one process) and they live there, so the auth server
          can end them through <C>POST /auth/backchannel-logout</C> (
          <GuideLink id="nextidp-store">Sessions in a store</GuideLink>).
        </p>
        <Code
          language="ts"
          title="src/auth.ts"
          label="Sessions in Redis"
          code={`import { idp, type SessionStore } from "nextidp/next";

const store: SessionStore = {
  get: (key) => redis.get(key),
  set: async (key, value, ttlSeconds) => { await redis.set(key, value, "EX", ttlSeconds); },
  delete: async (key) => { await redis.del(key); },
};

export const auth = idp({ store });`}
        />
      </Section>

      <Section id="node-api" title="Protect an API">
        <p className="article__text">
          An API needs only <C>IDP_ISSUER</C> and <C>IDP_AUDIENCE</C>, its own URI exactly as in{" "}
          <C>OAUTH_RESOURCES</C>. Each route names the scopes it needs. How tokens are checked, and
          how long a revoked one still works, is the same in every language (
          <GuideLink id="nextidp-api">How APIs check tokens</GuideLink>).
        </p>
        <Code
          language="ts"
          title="NestJS: app.module.ts and orders.controller.ts"
          label="Protecting a NestJS API"
          code={`import { CurrentToken, IdpModule, Public, Scopes, type AccessToken } from "nextidp/nestjs";

@Module({ imports: [IdpModule.forRoot()] }) // every route needs a token, unless @Public()
export class AppModule {}

@Controller("orders")
@Scopes("orders:read")
export class OrdersController {
  @Get()
  list(@CurrentToken() token: AccessToken) {
    return this.orders.of(token.subject);
  }

  @Public()
  @Get("health")
  health() {}
}`}
        />
        <Code
          language="ts"
          title="Express, or a Next.js route handler"
          label="Protecting an Express API or a route handler"
          code={`import { idp } from "nextidp/express";
const auth = idp();
app.get("/orders", auth.requireToken({ scopes: ["orders:read"] }), (req, res) =>
  res.json(ordersOf(auth.tokenOf(req)?.subject)),
);

// Next.js: src/app/api/orders/route.ts
export const GET = auth.withToken({ scopes: ["orders:read"] }, async (request, { token }) =>
  Response.json(await ordersOf(token.subject)),
);`}
        />
        <p className="article__text">
          Fastify and Hono have <C>requireToken()</C> too. A refused call gets 401 or 403 with the
          RFC 6750 challenge, and a token that can't be checked gets a 503, never a pass.
        </p>
      </Section>

      <Section id="node-mcp" title="An MCP server">
        <p className="article__text">
          With <C>resourceMetadata</C> on, an MCP server publishes its protected resource metadata,
          and every 401 names it, so MCP clients find the auth server to sign in with. Its tools
          call other APIs with <C>exchangeToken</C>: the person's token, traded for one meant for
          that API, within the client's <C>tokenExchange</C> policy, never passed on (
          <GuideLink id="nextidp-mcp">MCP servers</GuideLink>). The{" "}
          <a href={repo("tree/main/apps/example-mcp")}>example MCP server</a> is a whole one.
        </p>
        <Code
          language="ts"
          title="mcp.ts"
          label="An MCP server with nextidp/express"
          code={`import { idp } from "nextidp/express";

const auth = idp({
  audience: "https://mcp.example.com/mcp", // marked mcp in OAUTH_RESOURCES
  resourceMetadata: { scopes: ["orders:read"] },
});

app.use(auth.resourceMetadata()); // /.well-known/oauth-protected-resource/mcp
app.post("/mcp", auth.requireToken({ scopes: ["orders:read"] }), async (req, res) => {
  const orders = await auth.exchangeToken({
    subjectToken: auth.tokenOf(req).raw,
    resource: "https://orders.example.com",
  });
  // … the MCP request, its tools calling the orders API with \`Bearer \${orders}\`
});`}
        />
      </Section>

      <Section id="node-service" title="Call an API as a service">
        <p className="article__text">
          A service with a <strong>machine</strong> client (client ID and secret, linked to the APIs
          it calls) gets tokens of its own: kept until a minute before they expire, per scopes and
          API. With fast-http-client, <C>useServiceToken</C> puts them on every request to that API
          only, and gets a new one when it answers 401.
        </p>
        <Code
          language="ts"
          title="orders-client.ts"
          label="Calling an API as a service"
          code={`import { createHttp } from "fast-http-client";
import { idp } from "nextidp";

const auth = idp(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET

const orders = createHttp({ baseUrl: "https://orders.example.com" });
auth.useServiceToken(orders, { scopes: ["orders:read"], resource: "https://orders.example.com" });

// Or by hand: await auth.serviceToken({ scopes: ["orders:read"] })`}
        />
      </Section>

      <Section id="node-management" title="The management API">
        <p className="article__text">
          A service that manages accounts from its own screens looks people up, and asks for them to
          be signed out, disabled or enabled. Nothing it asks for happens until an admin approves it
          (<GuideLink id="security-management">Services that manage accounts</GuideLink>). It needs{" "}
          <C>MANAGEMENT_API=true</C> on the server, and a confidential client with the management
          API and its scopes.
        </p>
        <Code
          language="ts"
          title="accounts.ts"
          label="The management API's client"
          code={`import { isManagementError, management } from "nextidp/management";

const accounts = management(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET

const user = await accounts.findUser({ email: "ada@example.com" }); // undefined if none
const request = await accounts.disable(user.id, { reason: "Chargeback" }); // pending

const later = await accounts.request(request.id);
// approved, denied (later.note), expired, failed (later.problem) or still pending`}
        />
        <DataTable
          caption="The management client's calls"
          head={["Call", "What it does"]}
          rows={[
            [<C key="c">findUser(&#123; email &#125;)</C>, "An account, at once, or undefined"],
            [<C key="c">signOut(userId)</C>, "Asks for a sign-out everywhere"],
            [<C key="c">disable(userId, &#123; until, reason &#125;)</C>, "Asks for a disable"],
            [<C key="c">enable(userId)</C>, "Asks for an enable"],
            [<C key="c">request(id)</C>, "One request as it stands"],
            [
              <C key="c">requests(&#123; since, page &#125;)</C>,
              "This service's requests, 50 a page",
            ],
          ]}
        />
        <p className="article__text">
          For a platform with company customers, <C>management().organizations</C> is the
          organization API, its directory sync included:
          <DocsLink page="organizations" id="org-nextidp">
            Organizations
          </DocsLink>
          . The <a href={README}>README</a> lists every setting and option.
        </p>
      </Section>

      <Section id="node-webhooks" title="Webhooks">
        <p className="article__text">
          <C>auth.webhook(handler)</C> receives the server&apos;s webhooks: a route handler&apos;s{" "}
          <C>POST</C> in Next.js, middleware in Express and Hono, a plugin in Fastify (
          <C>auth.webhook(path, handler)</C>). It needs <C>clientId</C>, the service&apos;s own.
          With NestJS, guard a <C>@Public()</C> route with <C>WebhookGuard</C> and read the event
          with <C>@CurrentWebhook()</C>. <C>auth.verifyWebhook(request)</C> checks one yourself.
        </p>
        <p className="article__text">
          The events, what each carries, and the answers and retries are on
          <DocsLink page="webhooks">Webhooks</DocsLink>.
        </p>
      </Section>
    </>
  );
}
