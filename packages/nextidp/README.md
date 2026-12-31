# nextidp

Sign people in to your Next.js, Express, Fastify, Hono or Node app, and protect your APIs, with
[Next-Identity Server](https://github.com/sajanv88/next-identity-server), in one call. It does the
OpenID Connect work for you:

- the authorization code flow with PKCE;
- the ID token's checks (signature, issuer, audience, expiry, nonce);
- an encrypted session cookie, so no database is needed, or sessions in your own store
  (Redis, a database), which the auth server can then end ([back-channel
  logout](#sessions-in-a-store-and-back-channel-logout));
- refreshing tokens before they expire;
- signing out, of your app or of the auth server too;
- checking the access tokens your API is called with, and their scopes, in NestJS, Express,
  Fastify, Hono or a Next.js route handler ([below](#protecting-an-api));
- tokens for a service to call other APIs as itself ([below](#calling-an-api-as-a-service)).

It works with any OpenID Connect provider that supports the code flow with PKCE, but it's
made for, and tested against, Next-Identity Server.

```sh
npm i nextidp
```

ES module and CommonJS builds, with types. Node 24 or later, or an edge runtime
(Cloudflare Workers, Vercel Edge, Deno, Bun: [below](#edge-runtimes)). Next.js 15 or 16 (App
Router), Express (tested with 5) or anything else that takes Node middleware, Fastify 5,
Node's own HTTP server, Hono 4, and NestJS 11 or 12 for APIs.

For Python, [`nextidp` on PyPI](https://pypi.org/project/nextidp/) is the same package for
FastAPI, Flask and the MCP Python SDK, with the same settings, routes and cookie and store
format, so a Python app and a Node app with the same client ID share sessions.

## 1. Register your app on the auth server

In the auth server's **Admin → OIDC clients**, create a client (or declare it in
`clients:provision`):

- **Redirect URI:** `https://app.example.com/auth/callback`
- **Post-logout redirect URI:** `https://app.example.com/`, only if you want "sign out of the
  auth server too" (through `clients:provision`)
- **Public** (PKCE only, no secret), or **confidential** if your app should keep a secret.

## 2. Settings

Put these in your app's environment:

```sh
IDP_ISSUER=https://auth.example.com        # the auth server
IDP_CLIENT_ID=…                            # from step 1
IDP_CLIENT_SECRET=…                        # confidential clients only
IDP_APP_URL=https://app.example.com        # this app's origin
IDP_SECRET=…                               # ≥ 32 characters: openssl rand -base64 32
```

## 3. Wire it up

In a Next.js app (for Express or Node's own server, see [below](#express-or-node); for
Fastify, [Fastify](#fastify); for Hono, [Hono](#hono)):

```ts
// src/auth.ts
import { idp } from "nextidp/next";

export const auth = idp(); // reads IDP_* on first use, so `next build` needs none of them
```

```ts
// src/app/auth/[...nextidp]/route.ts
import { auth } from "@/auth";

export const { GET, POST } = auth.routes();
```

```ts
// src/proxy.ts (middleware.ts before Next.js 16)
import { auth } from "@/auth";

// Sends signed-out visitors of /dashboard to sign in, and refreshes tokens before they expire.
export const proxy = auth.proxy({ protect: ["/dashboard"] });

export const config = { matcher: ["/((?!auth/|_next/|favicon.ico).*)"] };
```

That's all. Now use the session:

```tsx
// src/app/dashboard/page.tsx
import { auth } from "@/auth";

export default async function Dashboard() {
  const session = await auth.requireSession("/dashboard"); // or auth.session(): null if signed out
  return <h1>Hello, {session.user.name ?? session.user.email}</h1>;
}
```

```tsx
// Signing in and out: plain links and forms to nextidp's routes
<a href="/auth/login?returnTo=/dashboard">Sign in</a>

<form method="post" action="/auth/logout">
  <button type="submit">Sign out</button>
  <button type="submit" name="signOutOfIdp" value="true">Sign out everywhere</button>
</form>
```

Link to `/auth/login` with a plain `<a>`, as above. A `<Link>`, a `router.push` or a prefetch
makes Next's client router fetch the route itself, and that fetch can't follow the redirect to
the auth server (another origin). So `auth.routes()` answers such a fetch (it carries the
`rsc` header) with a plain 200, "Sign-in needs a full page load.", and no cookie: the router
then loads the address as a whole page, which signs in as usual, and a sign-in already under
way keeps its cookie.

Calling an API as the signed-in person:

```ts
const session = await auth.session();
await fetch("https://api.example.com/orders", {
  headers: { authorization: `Bearer ${session?.accessToken}` },
});
```

## Express or Node

The same settings, the same routes. With **Express**:

```ts
import express from "express";
import { idp } from "nextidp/express";

const auth = idp(); // the IDP_* settings, read on first use
const app = express();

// Before your routes: answers nextidp's routes, and reads the session (refreshing it
// before it expires) for every other request.
app.use(auth.express());

app.get("/", (req, res) => {
  const session = auth.sessionOf(req); // null if signed out
  res.send(session ? `Hello, ${session.user.name}` : `<a href="/auth/login">Sign in</a>`);
});

// Signed out, a GET goes to sign in and comes back; anything else gets 401.
app.get("/dashboard", auth.requireSession(), (req, res) => {
  res.render("dashboard", { user: auth.sessionOf(req)?.user });
});
```

A body parser before it is fine: the sign-out form is read from what it parsed.

With **Node's own HTTP server**:

```ts
import { createServer } from "node:http";
import { idp } from "nextidp/node";

const auth = idp();

createServer(async (req, res) => {
  if (await auth.handle(req, res)) return;             // nextidp's routes
  const session = await auth.requireSession(req, res); // or auth.session(req, res): null if signed out
  if (!session) return;                                // sent to sign in
  res.end(`Hello, ${session.user.name}`);
}).listen(3000);
```

Read the session before you start the response: a refresh sets a new cookie. Read twice in
one request, it's refreshed once.

## Fastify

```ts
import Fastify from "fastify";
import { idp } from "nextidp/fastify";

const auth = idp();
const app = Fastify();

// Before your routes: answers nextidp's routes, and reads the session (refreshing it before
// it expires) for every other request, in every plugin and prefix of the app.
await app.register(auth.fastify());

app.get("/", async (request) => {
  const session = auth.sessionOf(request); // null if signed out
  return session ? `Hello, ${session.user.name}` : "Signed out";
});

// Signed out, a GET goes to sign in and comes back; anything else gets 401.
app.get("/dashboard", { onRequest: auth.requireSession() }, async (request) => {
  return { user: auth.sessionOf(request)?.user };
});
```

The sign-out form needs no form parser: nextidp reads it before Fastify parses bodies. A
refreshed session's cookie goes out through the reply, beside the cookies your route sets.

## Hono

On any runtime Hono runs on:

```ts
import { Hono } from "hono";
import { idp, type IdpEnv } from "nextidp/hono";

const auth = idp();
const app = new Hono<IdpEnv>();

app.all("/auth/*", auth.routes()); // nextidp's routes
app.use(auth.middleware());        // the session on every request, refreshed before it expires

app.get("/", (c) => {
  const session = c.get("session"); // null if signed out
  return c.text(session ? `Hello, ${session.user.name}` : "Signed out");
});

// Signed out, a GET goes to sign in and comes back; anything else gets 401.
app.get("/dashboard", auth.requireSession(), (c) => c.text(`Hello, ${c.get("session")?.user.name}`));

// An API: 401 or 403 with the RFC 6750 challenge, 503 if the token can't be checked.
app.get("/api/orders", auth.requireToken({ scopes: ["orders:read"] }), (c) =>
  c.json(ordersOf(c.get("token").subject)),
);
```

A refreshed session's cookie is added to whatever response the handler makes, its own
`Response` included.

## Edge runtimes

The core uses only Web APIs (`fetch`, `Request`/`Response`, `crypto.subtle`), so it runs on
Cloudflare Workers, Vercel Edge, Deno and Bun as well as Node: everything but `nextidp/node`,
`nextidp/express`, `nextidp/fastify` and `nextidp/nestjs`, which are for Node. Its tests run it in Cloudflare's
own runtime, `workerd`, with no Node compatibility turned on.

Where there's no `process.env` (Cloudflare Workers), pass the settings from the Worker's
bindings, read on first use:

```ts
import { Hono } from "hono";
import { idp, type IdpEnv } from "nextidp/hono";

type Bindings = { IDP_ISSUER: string; IDP_CLIENT_ID: string; IDP_APP_URL: string; IDP_SECRET: string };

let bindings: Bindings;
const auth = idp(() => ({ env: bindings })); // the IDP_* names, from the bindings

const app = new Hono<IdpEnv>();
app.all("/auth/*", auth.routes());
app.use(auth.middleware());

export default {
  fetch(request: Request, env: Bindings) {
    bindings = env;
    return app.fetch(request, env);
  },
};
```

Each isolate has its own memory, so `memoryStore()` there is per isolate. For sessions in a
store, use one every isolate reaches: a database, or Durable Objects. Cloudflare KV works too,
but it's eventually consistent: a back-channel logout can take a little while (up to about a
minute) to reach every location.

## The routes

All under `basePath` (default `/auth`):

| Route | What it does |
|---|---|
| `GET /auth/login?returnTo=/path` | Starts a sign-in, and comes back to `returnTo` (paths of this app only). Takes `prompt`, `reauthenticate=false` ([below](#asking-for-the-password-again)), `login_hint` ([below](#who-is-signing-in)), `ui_locales` ([below](#in-their-language)) and `organization` ([below](#to-which-organization)) too. |
| `GET /auth/callback` | Finishes it: the redirect URI you registered. |
| `POST /auth/logout` | Revokes the refresh token and ends this app's session. With `signOutOfIdp=true`, the auth server's too. |
| `POST /auth/refresh` | New tokens now, then back to the form's `returnTo`. |

The POST routes accept forms from this app's own pages only (they check `Origin`).

### Asking for the password again

`GET /auth/login?prompt=login` makes the auth server ask for the password even while its own
session is still live; `consent` shows the consent screen again; `select_account` asks which
account; `create` opens sign-up first, for an invitation to someone who may have no account
yet (with `login_hint`, their email is filled in; someone who has one signs in from there).
Several go together, separated by spaces (`prompt=login consent`). Any other value
(`none` included) is left out, and nothing else in the query reaches the auth server but
`login_hint`, `ui_locales` and `organization`.

Signing out of the app alone leaves the auth server's session live, so by default the next
sign-in goes straight through: on a shared computer, as the person before. With
`reauthenticateAfterSignOut: true`, signing out leaves a small cookie
(`__Secure-nextidp.signed-out` on https, on `basePath` only, 30 days; its value means
nothing) and the next sign-in sends `prompt=login`, once.

A "Create account" link starts at `/auth/login` too, and `prompt=login` would show the
sign-in form again once the account exists. Opt it out with `reauthenticate=false`: no
`prompt`, and the cookie stays for the next real sign-in. A `prompt` in the link wins over the
cookie.

```tsx
<a href="/auth/login?reauthenticate=false">Create account</a>
<a href={auth.signInPath("/settings", { prompt: "consent" })}>Review permissions</a>
```

`auth.signInPath(returnTo, { prompt, reauthenticate, loginHint, uiLocales, organization })` builds these links.

### Who is signing in

`GET /auth/login?login_hint=ada@acme.com` tells the auth server who is signing in, when the app
already knows (OIDC Core 3.1.2.1): an app that asks for the email first, or a link in an email.
Next-Identity Server sends someone whose company signs them in (single sign-on) straight to the
company's sign-in page, without its own. The hint is trimmed, and one longer than an email
address (254 characters) or with a control character is left out. With PAR it's pushed with the
rest.

```tsx
<a href={auth.signInPath("/", { loginHint: email })}>Continue</a>
```

### In their language

`GET /auth/login?ui_locales=nl` asks the auth server to show sign-in in that language (OIDC
Core 3.1.2.1): several, best first, separated by spaces (`ui_locales=nl en`). Pass the language
your app shows the person in. Next-Identity Server uses the first it has turned on, and keeps it
through sign-up, two-factor and consent; a language the person chose there wins. Up to 10 tags
shaped like `nl` or `nl-BE` are passed on, each once; anything else and none at all. With PAR
it's pushed with the rest.

```tsx
<a href={auth.signInPath("/", { uiLocales: locale })}>Sign in</a>
```

### To which organization

`GET /auth/login?organization=<id>` names the organization someone is signing in to, by the id
your platform gave it ([organizations](#organizations)). Next-Identity Server's sign-in page then
shows its name, and its company sign-in above every other way in. Only a UUID is passed on,
lowercased. With PAR it's pushed with the rest.

```tsx
<a href={auth.signInPath("/", { organization: org.id, loginHint: invite.email })}>Accept</a>
```

### Pushing the sign-in first (PAR)

With `pushedAuthorization`, `/auth/login` posts the sign-in's parameters to the auth server
first (RFC 9126), authenticated as at the token endpoint, and sends the browser to authorize
with only `client_id` and the one-time `request_uri` it got back. Nothing the browser carries,
keeps in its history or leaves in a log can then be read or changed.

```ts
const auth = idp({ /* … */ pushedAuthorization: true });
```

- `false` (the default): an ordinary authorize request. PKCE, `state` and `nonce` already
  protect the flow; pushing costs one more request per sign-in.
- `"auto"`: push when the auth server's discovery advertises
  `pushed_authorization_request_endpoint` (Next-Identity Server does), sign in the ordinary
  way when it doesn't.
- `true`: always push; without the endpoint, every sign-in fails.

The push is made when `/auth/login` is opened (a `request_uri` works once, for a minute), and
tried once. If it's refused or gets no answer, `/auth/login` answers 503, as when discovery
fails, and `onError` gets an `IdpError` with the code `pushed_authorization_failed`: it never
falls back to an ordinary authorize request.

## The session

```ts
type Session = {
  user: { id: string; email?: string; emailVerified?: boolean; name?: string; picture?: string };
  claims: JWTPayload;           // every claim of the ID token, checked
  accessToken: string;          // for APIs: Authorization: Bearer …
  accessTokenExpiresAt: number; // seconds since the epoch
  scope: string | undefined;
  canRefresh: boolean;          // offline_access was granted
};
```

The refresh token and the ID token stay inside the encrypted cookie: nothing in the browser
can read them.

`user` comes from the ID token's claims. Some auth servers (Next-Identity Server among them) put
the email and the name in userinfo instead: with `userinfo: true`, nextidp asks userinfo after
sign-in, and again when a refresh brings a new ID token, and fills `user`'s `email`,
`emailVerified`, `name` and `picture` from it (only those, so the cookie stays small; an email
comes with userinfo's own `email_verified` or none). If userinfo fails, or answers for another
`sub`, the sign-in goes ahead with what the ID token had, and `onError` is told. `claims`
stays the ID token's.

## All the settings

Pass them to `idp({...})`, or set the variable in brackets. A function works too,
`idp(() => ({...}))`, called on first use.

| Option | Default | |
|---|---|---|
| `issuer` (IDP_ISSUER) | | The auth server's URL. |
| `clientId` (IDP_CLIENT_ID) | | |
| `clientSecret` (IDP_CLIENT_SECRET) | none: a public client | Sent with HTTP Basic. |
| `appUrl` (IDP_APP_URL) | | This app's origin. |
| `secret` (IDP_SECRET) | | At least 32 characters. A list rotates it: the first encrypts, all decrypt (comma-separated in the variable). |
| `scopes` (IDP_SCOPES) | `openid profile email offline_access` | `offline_access` gets a refresh token. |
| `resource` (IDP_RESOURCE) | none | An API's URI (RFC 8707): the access token is then a JWT for it. |
| `audience` (IDP_AUDIENCE) | none: required to check tokens | For an API: its own URI, exactly as in the auth server's `OAUTH_RESOURCES`. Every token must name it. Never taken from `resource`, which is the API an app asks tokens *for*. |
| `acceptOwnTokens` | `false` | For an API: also accept an opaque token issued to its own `clientId` that doesn't name `audience`. |
| `resourceMetadata` (IDP_RESOURCE_METADATA) | `false` | For an API, an MCP server above all: publish its protected resource metadata (RFC 9728), `{ scopes, name }` for what it lists ([below](#an-mcp-server)). |
| `basePath` | `/auth` | Where the routes live. |
| `afterSignIn` | `/` | Where a sign-in lands without a `returnTo`. |
| `afterSignOut` | `/` | Where sign-out lands: also the post-logout redirect URI. |
| `errorPath` | `/` | Where a failed sign-in lands, with `?error=<code>`. |
| `signOutOfIdp` | `false` | Sign out of the auth server too, unless the form says otherwise. |
| `reauthenticateAfterSignOut` | `false` | After a sign-out, the next sign-in asks for the password again (`prompt=login`), unless its link says `reauthenticate=false` ([above](#asking-for-the-password-again)). |
| `userinfo` | `false` | Fill the session's email, name and picture from userinfo: one more request at sign-in, and at each refresh that brings a new ID token ([above](#the-session)). |
| `pushedAuthorization` | `false` | Push each sign-in's parameters first (PAR, RFC 9126), so the browser carries only a `request_uri`: `true`, or `"auto"` when discovery advertises it ([above](#pushing-the-sign-in-first-par)). |
| `sessionMaxAge` | 7 days | Renewed at every refresh. |
| `cookiePrefix` | `nextidp` | Cookies are `__Host-nextidp.session` on https. |
| `store` | none: sessions live in the cookie | Keep sessions in a store instead ([below](#sessions-in-a-store-and-back-channel-logout)). |
| `onError` | one `console.error` line | Told about every failure. Messages never hold tokens or claims. |

Anything missing or wrong is reported on the first request, with every setting named, in
`IdpError` with the code `misconfigured`.

## When a sign-in fails

The browser goes to `errorPath?error=<code>`, so your page can explain:

| Code | Meaning |
|---|---|
| `access_denied` | The person chose Deny. |
| `expired` | The sign-in took more than 10 minutes, or its cookie was lost. |
| `state_mismatch` | The answer wasn't for a sign-in this browser started. |
| `token_failed` | The auth server refused the code. |
| `invalid_id_token` | The ID token's signature, issuer, audience, expiry or nonce was wrong. |
| `refresh_failed` | The refresh token was refused. |

```ts
import { isSignInErrorCode } from "nextidp/next";

if (isSignInErrorCode(searchParams.error)) { /* … */ }
```

## Protecting an API

An API needs two settings: the auth server, and its own URI as the auth server lists it
in `OAUTH_RESOURCES`.

```sh
IDP_ISSUER=https://auth.example.com
IDP_AUDIENCE=https://api.example.com   # exactly as in OAUTH_RESOURCES
```

The apps that call it ask for tokens with `resource` set to that URI, and must be linked to
it on the auth server (`clients:provision`'s `resources`). Their access tokens are then JWTs
for this API: nextidp checks each one against the auth server's published keys (signature,
`typ` at+jwt, required, so no other kind of JWT passes for one; issuer, audience, expiry)
and the scopes the route needs, with no call to the auth server per request. The keys are
fetched once and kept ten minutes; a token signed with a key nextidp doesn't know yet makes it
fetch them again, at most once a minute, so a rotated key is picked up at once.

**NestJS** (11 or 12):

```ts
import { CurrentToken, IdpModule, Public, Scopes, type AccessToken } from "nextidp/nestjs";

@Module({ imports: [IdpModule.forRoot()] }) // reads IDP_*; or forRoot({ issuer, audience })
export class AppModule {}

@Controller("orders")
@Scopes("orders:read")                       // every route here needs it
export class OrdersController {
  @Get()
  list(@CurrentToken() token: AccessToken) {
    return this.orders.of(token.subject);
  }

  @Post()
  @Scopes("orders:write")                    // and this one needs this too
  create() {}

  @Public()                                  // no token needed
  @Get("health")
  health() {}
}
```

The guard protects every route of the app by default; pass `{ protectAll: false }` and use
`@UseGuards(IdpGuard)` to pick routes yourself. With `ConfigService`:
`IdpModule.forRootAsync({ inject: [ConfigService], useFactory: (config) => ({ issuer: …, audience: … }) })`.

**Express** (or anything with Connect-style middleware):

```ts
import { idp } from "nextidp/express";

const auth = idp(); // IDP_ISSUER and IDP_AUDIENCE

app.get("/orders", auth.requireToken({ scopes: ["orders:read"] }), (req, res) => {
  res.json(ordersOf(auth.tokenOf(req)?.subject));
});
```

**Fastify** (no plugin needed for an API):

```ts
import { idp } from "nextidp/fastify";

const auth = idp(); // IDP_ISSUER and IDP_AUDIENCE

app.get("/orders", { onRequest: auth.requireToken({ scopes: ["orders:read"] }) }, async (request) =>
  ordersOf(auth.tokenOf(request)?.subject),
);
```

**A Next.js route handler:**

```ts
// src/app/api/orders/route.ts
export const GET = auth.withToken({ scopes: ["orders:read"] }, async (request, { token }) =>
  Response.json(await ordersOf(token.subject)),
);
```

A refused call gets 401 (no token, or a bad one) or 403 (a scope missing), with the
`WWW-Authenticate` challenge of RFC 6750. If the token can't be checked at all (the auth
server is down), the answer is 503, never a pass. The checked token:

```ts
type AccessToken = {
  subject: string | undefined;  // the person, or for a service its client ID
  clientId: string | undefined; // the app the token was issued to
  isService: boolean;           // client credentials: no person involved
  scopes: string[];
  audience: string[];
  expiresAt: number | undefined;
  claims: Record<string, unknown>;
  raw: string;                  // the token as sent: for exchangeToken, never to pass on
};
```

A refusal's challenge names every scope the route needs (`scope="orders:read"`), on the 401
as well as the 403, and with `resourceMetadata` on, the metadata too.

**Opaque tokens.** A token asked for without `resource` isn't a JWT, and only introspection
can check it. Pass the API's own `clientId` and `clientSecret` (a confidential client) for
that. The auth server answers only for tokens this client was issued, or tokens for an API
it's linked to, and nextidp still requires the token to name `audience`: a token this client
was issued for something else passes only with `acceptOwnTokens: true`. Answers are kept
for a minute at most, so a revoked token is refused within a minute. For APIs, prefer JWTs:
ask for tokens with `resource`.

## An MCP server

An MCP client (Claude, Cursor, VS Code) finds the auth server from the MCP server itself:
its first call gets a 401 naming the server's protected resource metadata (RFC 9728), which
names the auth server. Turn it on, with the scopes the tools need:

```ts
// nextidp/express; the same in nextidp/hono, nextidp/fastify, nextidp/node and nextidp/next
const auth = idp({
  issuer: "https://auth.example.com",
  audience: "https://mcp.example.com/mcp", // exactly as in OAUTH_RESOURCES, marked mcp
  resourceMetadata: { scopes: ["orders:read"], name: "Orders" },
});

app.use(auth.resourceMetadata()); // GET /.well-known/oauth-protected-resource/mcp
app.post("/mcp", auth.requireToken({ scopes: ["orders:read"] }), mcpHandler);
```

- **The document** is served at `/.well-known/oauth-protected-resource` followed by the
  audience's path, as RFC 9728 places it, to any origin (an MCP client in a browser reads it
  too): `resource`, `authorization_servers`, `scopes_supported` (never `offline_access`),
  `resource_name`. The audience must be an http(s) URL.
- **Each adapter serves it:** `app.use(auth.resourceMetadata())` in Express and Hono,
  `await app.register(auth.resourceMetadata())` in Fastify (on the app, not under a prefix),
  `if (await auth.resourceMetadata(req, res)) return;` on Node's own server, and in Next.js
  `export const { GET, OPTIONS } = auth.resourceMetadata();` in
  `app/.well-known/oauth-protected-resource/[[...path]]/route.ts`. Anywhere else,
  `auth.resourceMetadataResponse(request)` answers a Web `Request` (undefined for any other
  path).
- **Every 401 and 403** then says `resource_metadata="<its URL>"` in `WWW-Authenticate`,
  with every scope the route needs.

Each MCP request is checked like any API call: locally, against the kept keys, so a tool call
costs no round trip to the auth server (an opaque token's introspection answer is kept a
minute). However short a tool call is, the token it runs under was checked when the request
came in.

### Calling another API for the person

An MCP server mustn't pass the person's token on: it was issued for the MCP server alone.
With token exchange (RFC 8693) it trades the token for one meant for the API it calls, as the
same person, with its own client (a confidential one: `clientId` and `clientSecret`), within
the policy the auth server has for that client (`tokenExchange` in Next-Identity Server's
provisioning file):

```ts
const token = auth.tokenOf(req); // checked by requireToken
const crm = await auth.exchangeToken({
  subjectToken: token.raw,
  resource: "https://crm.example.com",
  scopes: ["crm:read"], // optional: within the token's and the policy's
});
await fetch("https://crm.example.com/contacts", { headers: { authorization: `Bearer ${crm}` } });
```

The exchanged token is kept until a minute before it expires, and never past the token it
came from, per token, API and scopes; calls at the same time share one request, and a refusal
isn't kept. An MCP client sends the same token until it expires, so a burst of tool calls
costs one exchange. A refusal throws `IdpError` with the code `token_exchange_failed` and the auth
server's error code in the message. The example in
[apps/example-mcp](https://github.com/sajanv88/next-identity-server/tree/main/apps/example-mcp)
is a whole MCP server built this way.

## Calling an API as a service

A service that calls another API as itself, with no person involved, gets its own tokens
(the client credentials grant). It needs a **machine** client on the auth server (in
`clients:provision`: `"type": "machine"`, with the `scopes` it may ask for and the
`resources` it may call), and its credentials:

```sh
IDP_ISSUER=https://auth.example.com
IDP_CLIENT_ID=…
IDP_CLIENT_SECRET=…
IDP_RESOURCE=https://orders.example.com   # optional: the API, when a call names none
```

```ts
import { idp } from "nextidp"; // or nextidp/express, nextidp/fastify, nextidp/node, nextidp/next

const auth = idp();

const token = await auth.serviceToken({
  scopes: ["orders:read"],
  resource: "https://orders.example.com",
});
await fetch("https://orders.example.com/orders", {
  headers: { authorization: `Bearer ${token}` },
});
```

A token is kept until a minute before it expires (half its life, if that's shorter), one per
scopes and API, and calls at the same time share one request to the auth server. If an API
refuses one (401), `auth.dropServiceToken(token)` forgets it. With
[fast-http-client](https://www.npmjs.com/package/fast-http-client), that's done for you:

```ts
import { createHttp } from "fast-http-client";

const orders = createHttp({ baseUrl: "https://orders.example.com" });
auth.useServiceToken(orders, { scopes: ["orders:read"], resource: "https://orders.example.com" });

const { data } = await orders.get("/orders"); // with the token; a 401 gets a new one, once
```

The token goes only to the API's origin: that of `resource` (here
`https://orders.example.com`), or the ones you list in `origins`. A request through the same
client to any other origin goes out without it, so a URL from elsewhere can't carry the token
away. Without an http(s) `resource` or `origins`, `useServiceToken` refuses to start.

In **NestJS**, inject the instance `IdpModule` holds (with `{ protectAll: false }` if the app
doesn't check tokens itself):

```ts
import { Inject, Injectable } from "@nestjs/common";
import { IDP, type Idp } from "nextidp/nestjs";

@Injectable()
export class OrdersClient {
  constructor(@Inject(IDP) private readonly auth: Idp) {}

  async list() {
    const token = await this.auth.serviceToken({ scopes: ["orders:read"] });
    // …
  }
}
```

A refusal throws `IdpError` with the code `service_token_failed` and the auth server's
status (`invalid_scope` for a scope the client may not have, `invalid_target` for an API it
isn't linked to).

## Managing accounts (Next-Identity Server)

`nextidp/management` is a service's side of Next-Identity Server's management API, for a product
whose operators manage accounts from its own screens. It's that server's own API, not OpenID
Connect, and it's on only with `MANAGEMENT_API=true` there. A lookup answers at once; a sign-out,
a disable or an enable **waits for an admin's approval**, so what comes back is a request to
check on, not something done.

The service needs a confidential client with the management API and its scopes
(`management:users.read` to look up, `management:users.manage` to ask and check), and runs on the
server: the client secret is in its settings.

```ts
import { isManagementError, management } from "nextidp/management";

const accounts = management(); // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET

const user = await accounts.findUser({ email: "ada@example.com" }); // or { id }; undefined if none
const request = await accounts.disable(user.id, { until: "2027-01-31T00:00:00Z", reason: "Chargeback" });
// request.status === "pending": store request.id

const later = await accounts.request(request.id);
// later.status: "pending" (still waiting), "approved" (done), "denied" (later.note says why),
// "expired" (nobody decided within 7 days) or "failed" (approved, but something had changed:
// later.problem)

// Everything decided since the last check, for a job that syncs them:
const { requests, pageCount } = await accounts.requests({ since: lastCheck, page: 1 });
```

| Call | Scope | Answers |
|---|---|---|
| `findUser({ email })`, `findUser({ id })` | read | The account, or undefined |
| `signOut(userId)` | manage | A request: sign out everywhere |
| `disable(userId, { until?, reason? })` | manage | A request: disable, until a date within a year or until enabled |
| `enable(userId)` | manage | A request: enable again |
| `request(id)` | manage | The request as it stands now, or undefined |
| `requests({ status?, userId?, since?, page? })` | manage | `{ requests, page, pageCount, total }`, newest first, 50 a page |

A refusal throws a `ManagementError` (an `IdpError` with the code `management_refused`): check it
with `isManagementError`, and read `refusal` for the API's code: `admin_account` (only another
admin manages an admin), `not_disabled`, `disabled_by_admin` (an enable for an account an admin
disabled on the admin pages), `too_many_pending` (100 waiting), `insufficient_scope`,
`invalid_token`, `invalid_request`. No answer at all is `management_unavailable`. Tokens are
asked for per scope and kept; one the API refuses is renewed once. `url` overrides the API's
address (`<issuer>/api/auth/management` by default).

With NestJS, `IdpModule.forRoot(settings, { management: true })` (or `forRootAsync`) provides one
under the `MANAGEMENT` token, with the module's settings:

```ts
import { Inject, Injectable } from "@nestjs/common";
import { MANAGEMENT, type Management } from "nextidp/nestjs";

@Injectable()
export class AccountsService {
  constructor(@Inject(MANAGEMENT) private readonly accounts: Management) {}

  suspend(userId: string) {
    return this.accounts.disable(userId, { reason: "Suspended by an operator" });
  }
}
```

### Organizations

For a platform whose customers are companies, `organizations` on the same client is
Next-Identity Server's organization API (`ORGANIZATION_API=true` there). It's for one client
only, the one an admin chooses as the platform on the server's Organizations screen; any other,
or any before one is chosen, is refused with `not_the_platform`. The platform creates
organizations under its own ids, proves their email domains with DNS records, and acts on the
accounts at those domains **at once**, without an admin's approval. Accounts elsewhere, and
admins', are out of its reach: they read as none.

```ts
const { organizations } = management();
const acting = { actingUser: session.user.id }; // recorded beside each change as X-Acting-User

const acme = await organizations.create(
  { id: org.id, name: "Acme", domains: ["acme.com"] },
  acting,
);
// acme.domains[0].record: { name: "_next-identity.acme.com", value: "next-identity-domain=…" }
// The customer publishes that TXT record; then:
const { missing } = await organizations.verifyDomains(acme.id, acting); // [] once it's there

const ada = await organizations.findAccount(acme.id, { email: "ada@acme.com" });
if (ada) await organizations.disable(acme.id, ada.id, { reason: "Left the company", ...acting });
```

| Call | Scope | Answers |
|---|---|---|
| `create({ id, name, domains? })` | `organizations:manage` | The organization, with each domain's record |
| `get(id)` | `organizations:manage` | The organization, or undefined |
| `rename(id, name)`, `setDomains(id, domains)` | `organizations:manage` | The organization; verified domains it keeps stay verified |
| `verifyDomains(id)` | `organizations:manage` | `{ organization, missing }` |
| `settings(id, { requireSso?, requireTwoFactor? })` | `organizations:manage` | The organization; with `requireSso`, its managed accounts must use its company sign-in once that's on; with `requireTwoFactor`, they must set up two-factor unless they sign in through it |
| `setupLink(id, { directorySync? })` | `organizations:manage` (and `organizations:directory` with `directorySync`) | `{ url, expiresAt }`: a single-use link, valid 24 hours, for the organization's admin to set up its company sign-in, and directory sync with `directorySync: true` |
| `endSetupLinks(id)` | `organizations:manage` | How many were live: ends every setup link the organization was given, and the setup sessions they started |
| `delete(id)` | `organizations:manage` | True, or false when there was none; its company sign-in goes with it |
| `accounts(id, { page? })` | `organizations:accounts` | `{ accounts, page, pageCount, total }`, 50 a page |
| `findAccount(id, { email })`, `findAccount(id, { id })` | `organizations:accounts` | The account, or undefined |
| `signOut(id, userId)` | `organizations:accounts` | The account, signed out everywhere |
| `disable(id, userId, { until?, reason? })` | `organizations:accounts` | The account, disabled until a date within a year or until enabled |
| `enable(id, userId)` | `organizations:accounts` | The account; only a disable this organization made |
| `resetTwoFactor(id, userId)` | `organizations:accounts` | The account, two-factor off, its passkeys removed, signed out everywhere |
| `groups(id, { page? })` | `organizations:accounts` | `{ groups, page, pageCount, total }`: the groups its directory pushed over SCIM, by name, 50 a page, each with `name`, `externalId` and how many members the directory pushed |
| `groupMembers(id, groupId, { page? })` | `organizations:accounts` | `{ group, accounts, page, pageCount, total }`: its managed members, or undefined for no such group |
| `accountGroups(id, userId)` | `organizations:accounts` | The groups a managed account is in, or undefined |
| `directory(id)` | `organizations:directory` | `{ url, token }`: the SCIM URL for its identity provider and the token in force (`createdAt`, `expiresAt`, `lastUsedAt`, never the token), or undefined when directory sync is off on the server |
| `directoryToken(id)` | `organizations:directory` | `{ url, token, expiresAt }`: a new token, shown once; the one before stops at once |
| `revokeDirectoryToken(id)` | `organizations:directory` | True, or false when there was none |

Every change takes `{ actingUser }`, the platform's user who asked, at most 200 characters; the
server records it and trusts it for nothing. Refusals are `ManagementError`s as above, with
`not_the_platform`, `exists` (that id is taken), `domain_taken` (another organization claims the
domain), `disabled_elsewhere` (an enable for a disable this organization didn't make),
`not_disabled`, `admin_account` and `invalid_request` among their codes.

## Sessions in a store, and back-channel logout

By default a session lives in its encrypted cookie, which only the browser holds: the auth
server can't end it, and signing out can't take back a copy of the cookie. Give nextidp a
`store` and sessions live there instead, with only a sealed reference in the cookie:

```ts
import { idp, memoryStore } from "nextidp/next"; // or nextidp/express, nextidp/fastify, nextidp/node

export const auth = idp({ store: memoryStore() }); // one process only: use Redis to share
```

A store is three functions over strings nextidp has already encrypted, so a copy of the
store holds no readable tokens. With Redis (ioredis):

```ts
import type { SessionStore } from "nextidp";

const store: SessionStore = {
  get: (key) => redis.get(key),
  set: async (key, value, ttlSeconds) => { await redis.set(key, value, "EX", ttlSeconds); },
  delete: async (key) => { await redis.del(key); },
};
```

Then:

- **Signing out ends the session for good**: an old copy of the cookie is signed out too.
- **Back-channel logout**: when someone's session ends on the auth server (they sign out
  there, an admin signs them out everywhere, the account is disabled), it posts a signed
  logout token to `POST /auth/backchannel-logout`, and nextidp ends this app's sessions from
  that auth-server session. Register the address with the client, in `clients:provision`:
  `"backchannelLogoutUri": "https://app.example.com/auth/backchannel-logout"` (https, or a
  loopback address in development). The auth server sends it only to apps that hold a
  refresh token for that session, so keep `offline_access` in the scopes.
- **Several instances** sharing the store share sessions, and one that refreshes a session
  just after another did keeps it, instead of signing the person out.

Each read of a session costs a store lookup or three (the session, and whether the auth
server ended it). Apps sharing a store are kept apart by their client ID.

## Receiving webhooks

Next-Identity Server can tell a service when someone signs up, is disabled or deleted, signs
out everywhere, or when an app or a trusted origin changes. An admin adds the webhook on
`/admin/webhooks`, for one of the services they made; each event is a Security Event Token
(RFC 8417) posted to its URL (RFC 8935), signed with the server's keys and addressed to that
service's client ID. There's no shared secret: nextidp checks it against the issuer's keys.

It needs `issuer` and `clientId` (`IDP_ISSUER`, `IDP_CLIENT_ID`): the service's own.

```ts
// Next.js: app/identity-events/route.ts
import { auth } from "@/auth";

export const POST = auth.webhook(async (event) => {
  if (event.type === "user.deleted") await removeCustomer(String(event.payload.user_id));
});
```

```ts
app.post("/identity-events", auth.webhook(handler)); // Express, Hono
await app.register(auth.webhook("/identity-events", handler)); // Fastify
```

With NestJS, guard a `@Public()` route with `WebhookGuard` and read the event with
`@CurrentWebhook()`:

```ts
@Public()
@UseGuards(WebhookGuard)
@Post("identity-events")
@HttpCode(202)
receive(@CurrentWebhook() event: WebhookEvent) { … }
```

Each webhook is checked: the content type `application/secevent+jwt`, `typ` secevent+jwt, the
issuer's signature, `iss`, `aud` the client ID, a `jti`, and `iat` no older than `maxAge`
(5 minutes; `auth.webhook(handler, { maxAge })`). The handler gets:

- `type`: `user.created`, `user.updated`, `user.signed_in`, `user.signed_out_everywhere`,
  `user.disabled`, `user.enabled`, `user.deleted`, `user.credential_changed`, `access.removed`,
  `client.created`, `client.updated`, `client.disabled`, `client.enabled`, `client.deleted`,
  `trusted_origin.added`, `trusted_origin.removed`, or `verification` (sent when the webhook
  is added, and by its Send a test event).
- `payload`: ids and fixed words, such as `user_id`, and `email`, `email_verified` and
  `name` on account events when the webhook includes personal data.
- `jti`, `uri` (the event's URI in the token), `issuedAt` and `claims`.

The answer is 202 once the handler returns. A webhook that doesn't check out gets RFC 8935's
400 with `err` (`invalid_request`, `invalid_key`, `invalid_issuer`, `invalid_audience`,
`authentication_failed`), and the server doesn't send it again, except for `invalid_key`.
When the issuer's keys can't be fetched the answer is 503, and when the handler throws 500:
the server tries again 15 minutes, 1 hour and 8 hours later.

A webhook can arrive twice: the server sends it again when it didn't see your answer. Its
`jti` stays the same, so keep the ones you've handled for a day if a repeat matters. Events
can also arrive out of order, since a retry comes after later events: compare each one's
`occurred_at` (in the payload) with the last you handled for that account, and ignore an
older one.

To check one yourself, `auth.verifyWebhook(request)` returns the event or throws an
`IdpError` with code `invalid_webhook` (its `webhookError` is the `err`), and
`auth.webhookErrorResponse(error)` is the answer for it.

## License

MIT
