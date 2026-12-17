import { repo } from "@/content/site";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable } from "../content/content";
import { Step, Steps } from "../steps/steps";

const NPM = "https://www.npmjs.com/package/nextidp";
const PYPI = "https://pypi.org/project/nextidp/";

/** nextidp: the package that does an app's side of sign-in, and checks tokens for APIs. */
export function Nextidp() {
  return (
    <Section id="nextidp" title="Apps and APIs with nextidp">
      <p className="article__text">
        <a href={NPM}>nextidp</a> does an app's whole side of OpenID Connect in one call: the code
        flow with PKCE, the ID token's checks, an encrypted session cookie (no database), refreshing
        tokens before they expire, and signing out of the app or of this server too. It's what the{" "}
        <a href={repo("tree/main/apps/example-client")}>example client</a> runs on. It's on npm for
        Node.js, below, and on <a href={PYPI}>PyPI</a> for Python, with the same settings and routes
        (<a href="#nextidp-python">Python: FastAPI and Flask</a>).
      </p>
      <Steps>
        <Step title="Install it and register the app">
          <Code language="sh" title="Terminal" label="Installing nextidp" code="npm i nextidp" />
          <p className="article__text">
            In OIDC clients, register the app with the redirect URI{" "}
            <C>https://app.example.com/auth/callback</C>. Public works (PKCE alone), or confidential
            if the app keeps a secret.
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
}

// Sign in: <a href="/auth/login?returnTo=/dashboard">Sign in</a>
// Sign out: <form method="post" action="/auth/logout">, with a button named
// signOutOfIdp and the value true to sign out of the auth server too.`}
          />
          <p className="article__text">
            <C>session.accessToken</C> calls your APIs as the person. The refresh token and the ID
            token stay in the encrypted cookie: nothing in the browser can read them.
          </p>
        </Step>
      </Steps>

      <Subheading id="nextidp-routes">Its routes, and when a sign-in fails</Subheading>
      <DataTable
        caption="nextidp's routes"
        head={["Route", "What it does"]}
        rows={[
          [
            <C key="r">GET /auth/login?returnTo=/path</C>,
            "Starts a sign-in that comes back to the path",
          ],
          [<C key="r">GET /auth/callback</C>, "Finishes it: the redirect URI you registered"],
          [
            <C key="r">POST /auth/logout</C>,
            "Revokes the refresh token and ends the app's session",
          ],
          [<C key="r">POST /auth/refresh</C>, "New tokens now, then back to the form's returnTo"],
        ]}
      />
      <p className="article__text">
        A failed sign-in lands on <C>/?error=</C> with <C>access_denied</C>, <C>expired</C>,{" "}
        <C>state_mismatch</C>, <C>token_failed</C>, <C>invalid_id_token</C> or <C>refresh_failed</C>
        , for your page to explain. The <a href={NPM}>README</a> lists every setting.
      </p>
      <p className="article__text">
        To show sign-in in the language your app shows the person in, add <C>ui_locales</C> to the
        sign-in link (<C>/auth/login?ui_locales=nl</C>, or{" "}
        <C>{'auth.signInPath("/", { uiLocales: "nl" })'}</C>): the auth server uses it when that
        language is on (<a href="#languages">Languages</a>).
      </p>

      <Subheading id="nextidp-node">Express and Node apps</Subheading>
      <p className="article__text">
        The same settings and routes, from <C>nextidp/express</C> or, for Node's own HTTP server,{" "}
        <C>nextidp/node</C> (<C>auth.handle(req, res)</C>, then <C>auth.requireSession(req, res)</C>
        ).
      </p>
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

      <Subheading id="nextidp-hono">Hono, and edge runtimes</Subheading>
      <p className="article__text">
        <C>nextidp/hono</C> works wherever Hono does. The core uses only Web APIs, so it runs on
        Cloudflare Workers, Vercel Edge, Deno and Bun as well as Node; on Workers, pass the settings
        from the bindings: <C>{"idp(() => ({ env: bindings }))"}</C>.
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

      <Subheading id="nextidp-api">Protecting your API</Subheading>
      <p className="article__text">
        An API needs only <C>IDP_ISSUER</C> and <C>IDP_AUDIENCE</C>, its own URI exactly as in{" "}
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
        <C>access=2m</C> for an MCP server. An exchanged token lasts its API's lifetime, and nextidp
        never keeps one past the token it came from.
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

      <Subheading id="nextidp-store">Sessions in a store, and back-channel logout</Subheading>
      <p className="article__text">
        Sessions live in their encrypted cookie by default. Pass a <C>store</C> (Redis, a database,
        or <C>memoryStore()</C> for one process) and they live there, so this server can end them:
        register <C>https://app.example.com/auth/backchannel-logout</C> as the client's{" "}
        <C>backchannelLogoutUri</C> in <C>clients:provision</C>, and when someone's session ends
        here, the app's sessions from it end too.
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

      <Subheading id="nextidp-service">Calling an API as a service</Subheading>
      <p className="article__text">
        A service with a <strong>machine</strong> client (client ID and secret, linked to the APIs
        it calls) gets tokens of its own: kept until a minute before they expire, per scopes and
        API. With fast-http-client, <C>useServiceToken</C> puts them on every request, and gets a
        new one when an API answers 401.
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

      <Subheading id="nextidp-mcp">An MCP server</Subheading>
      <p className="article__text">
        With <C>resourceMetadata</C> on, an MCP server publishes its protected resource metadata,
        and every 401 names it, so MCP clients find this server to sign in with. Its tools call
        other APIs with <C>exchangeToken</C>: the person's token, traded for one meant for that API,
        within the client's <C>tokenExchange</C> policy, never passed on.
      </p>
      <p className="article__text">
        Each MCP request is checked as above, locally against the kept keys, so however short a tool
        call is, it costs no round trip to this server. Each exchanged token is kept until a minute
        before it expires, and never past the token it came from, per token, API and scopes; calls
        at the same time share one request, and a refusal isn't kept. An MCP client sends the same
        token until it expires, so a burst of tool calls costs one exchange.
      </p>
      <p className="article__text">
        <strong>How long a revoked token still works.</strong> Because the MCP server checks tokens
        locally, a token whose person signed out, or whose tokens were revoked, still passes until
        it expires, plus the 60 seconds of clock skew nextidp allows. That window is the MCP
        server's access token lifetime, so give it a short one in <C>OAUTH_RESOURCES</C>:{" "}
        <C>https://mcp.example.com/mcp mcp access=2m</C> makes it three minutes at most. The calls
        its tools make have their own window: an exchanged token lasts the lifetime of the API it's
        for (that API's <C>access=</C>), and nextidp never keeps one past the token it came from.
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

      <Subheading id="nextidp-python">Python: FastAPI and Flask</Subheading>
      <p className="article__text">
        <a href={PYPI}>nextidp on PyPI</a> is the same package for Python 3.11 or later: the same{" "}
        <C>IDP_*</C> settings, the same routes under <C>/auth</C>, and the same cookies and store
        records, so a Python app and a Node app with the same client ID share sessions.{" "}
        <C>nextidp.Idp</C> is synchronous, for Flask and other WSGI apps; <C>nextidp.aio.Idp</C> is
        the same API for asyncio.
      </p>
      <Code
        language="sh"
        title="Terminal"
        label="Installing nextidp for Python"
        code={`pip install "nextidp[fastapi]"   # or [flask], [mcp]
uv add "nextidp[fastapi]"        # in a uv project`}
      />
      <Code
        language="python"
        title="FastAPI: app.py"
        label="Signing people in to a FastAPI app"
        code={`from typing import Annotated

from fastapi import Depends, FastAPI
from nextidp import Session
from nextidp.fastapi import Idp

idp = Idp()  # IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL and IDP_SECRET
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)  # the routes, and the session on every other request


@app.get("/dashboard")
async def dashboard(session: Annotated[Session, Depends(idp.require_session)]):
    return {"hello": session.user.name}`}
      />
      <Code
        language="python"
        title="Flask: app.py"
        label="Signing people in to a Flask app"
        code={`from flask import Flask
from nextidp.flask import Idp, current_session, require_session

app = Flask(__name__)
Idp(app, sign_in=True)


@app.get("/dashboard")
@require_session
def dashboard():
    return {"hello": current_session().user.name}`}
      />
      <p className="article__text">
        Sessions go in a store the same way: <C>Idp(store=RedisStore(redis.asyncio.Redis()))</C>{" "}
        from <C>nextidp.aio</C> (or <C>RedisStore(redis.Redis())</C> from <C>nextidp</C>), which
        also turns on <C>/auth/backchannel-logout</C>. The{" "}
        <a href={repo("tree/main/apps/example-py")}>example Python app</a> is a whole FastAPI one.
      </p>

      <Subheading id="nextidp-python-api">Python APIs, MCP servers and services</Subheading>
      <p className="article__text">
        An API passes its <C>audience</C>; each route names the scopes it needs. Tokens are checked
        as in the npm package: a JWT locally against the kept keys, an opaque token by introspection
        (kept a minute), and an MCP server's exchanged tokens kept per token, API and scopes, never
        past the token they came from. A token that can't be checked right now, while the auth
        server is down, gets a 503, never a pass.
      </p>
      <Code
        language="python"
        title="FastAPI, or Flask"
        label="Protecting a Python API"
        code={`from typing import Annotated

from fastapi import FastAPI, Security
from nextidp import AccessToken
from nextidp.fastapi import Idp

idp = Idp(audience="https://api.example.com")
app = FastAPI(lifespan=idp.lifespan)
idp.install(app)


@app.get("/orders")
async def orders(
    token: Annotated[AccessToken, Security(idp.require_token, scopes=["orders:read"])],
):
    return list_orders(token.subject)


# Flask: Idp(app, audience=...), then @require_token(scopes=["orders:read"]) and current_token()`}
      />
      <Code
        language="python"
        title="mcp_server.py"
        label="An MCP server with the MCP Python SDK"
        code={`from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.mcpserver import MCPServer
from nextidp import ResourceMetadata
from nextidp.aio import Idp
from nextidp.mcp import TokenVerifier, auth_settings

idp = Idp(
    audience="https://mcp.example.com/mcp",
    resource_metadata=ResourceMetadata(scopes=["orders:read"]),
)
server = MCPServer(
    "Orders",
    token_verifier=TokenVerifier(idp),
    auth=auth_settings(idp, required_scopes=["orders:read"]),
)


@server.tool()
async def list_orders() -> list[dict]:
    caller = get_access_token()
    token = await idp.exchange_token(caller.token, resource="https://orders.example.com")
    ...  # call the orders API with \`token\`, never \`caller.token\``}
      />
      <Code
        language="python"
        title="orders_client.py"
        label="Calling an API as a service from Python"
        code={`import httpx
from nextidp.aio import Idp

idp = Idp()  # IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET and IDP_RESOURCE

auth = idp.service_token_auth(scopes=["orders:read"])  # sent to IDP_RESOURCE's origin only
async with httpx.AsyncClient(auth=auth) as client:
    await client.get("https://orders.example.com/orders")`}
      />
      <p className="article__text">
        The <a href={repo("tree/main/packages/nextidp-py#readme")}>README</a> lists every setting.
      </p>
    </Section>
  );
}
